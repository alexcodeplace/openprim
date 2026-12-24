import { and, eq, inArray } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import type { OrderActor } from '../types.js'
import { orderLine, refundIntent } from '../schema.js'
import { claimRefundIntentInTx } from '../returns/execute-refund.js'
import { cumulativeRefundTargets } from './allocation.js'
import { internalAccountPaymentRef } from './keys.js'
import { OrderFinanceError, safely } from './errors.js'
import { ACTIVE_REFUNDS, REFUNDABLE, databaseNow, integrity, loadFinance, loadItems, loadOrder, refundView } from './rows.js'
import { orderFinanceRefund, orderFinanceRefundItem, type OrderFinanceSchema } from './schema.js'
import type { OrderFinanceRefund, OrderFinanceRefundItem, RequestOrderRefundInput } from './types.js'
import * as validate from './validate.js'

/** Claims both original order capacity and exact owned-item/tender capacity, without external effects. */
export async function requestOrderRefund<S extends OrderFinanceSchema>(tx: PostgresTransaction<S>, actorValue: OrderActor, inputValue: RequestOrderRefundInput): Promise<OrderFinanceRefund> {
  getTransactionIdentity(tx)
  const actor = validate.actor(actorValue), input = validate.refundRequest(inputValue)
  const requestHash = await validate.hash({ actor, input })
  return safely(() => tx.transaction(async scoped => {
    const purchase = await loadOrder(scoped, input.orderId, true)
    const finance = await loadFinance(scoped, input.orderId, true)
    const items = await loadItems(scoped, input.orderId)
    const byId = new Map(items.map(item => [item.itemId, item]))
    for (const requested of input.items) {
      const item = byId.get(requested.itemId)
      if (!item || (!actor.isAdmin && (actor.vendorId === undefined || item.vendorId !== actor.vendorId))) {
        throw new OrderFinanceError('ORDER_FINANCE_NOT_FOUND')
      }
    }
    integrity(purchase.financeManaged && finance.currency === purchase.currency && finance.totalMinor === purchase.total)
    const [existing] = await scoped.select().from(orderFinanceRefund)
      .where(and(eq(orderFinanceRefund.orderId, input.orderId), eq(orderFinanceRefund.operationId, input.operationId))).limit(1)
    if (existing) {
      if (existing.requestHash !== requestHash) throw new OrderFinanceError('ORDER_FINANCE_CONFLICT')
      return refundView(scoped, existing)
    }
    if (finance.status !== 'paid' || !REFUNDABLE.some(status => status === purchase.status)) throw new OrderFinanceError('ORDER_FINANCE_INVALID_STATE')
    integrity(purchase.chargeRef === (finance.providerRef ?? internalAccountPaymentRef(purchase.id)))
    const [active] = await scoped.select({ id: orderFinanceRefund.id }).from(orderFinanceRefund)
      .where(and(eq(orderFinanceRefund.orderId, input.orderId), inArray(orderFinanceRefund.state, [...ACTIVE_REFUNDS]))).limit(1)
    if (active) throw new OrderFinanceError('ORDER_FINANCE_BUSY')
    const allocated: OrderFinanceRefundItem[] = []
    for (const requested of input.items) {
      const item = byId.get(requested.itemId)!
      if (requested.amountMinor > item.totalMinor - item.refundedMinor) throw new OrderFinanceError('ORDER_FINANCE_REFUND_EXCEEDS_ITEM')
      const before = cumulativeRefundTargets(item, item.refundedMinor)
      integrity(before.vendorMinor === item.refundedVendorMinor && before.taxMinor === item.refundedTaxMinor
        && before.netMinor === item.refundedNetMinor && before.externalMinor === item.refundedExternalMinor && before.creditMinor === item.refundedCreditMinor)
      const after = cumulativeRefundTargets(item, item.refundedMinor + requested.amountMinor)
      allocated.push({ itemId: item.itemId, amountMinor: requested.amountMinor, vendorMinor: after.vendorMinor - before.vendorMinor,
        taxMinor: after.taxMinor - before.taxMinor, netMinor: after.netMinor - before.netMinor,
        externalMinor: after.externalMinor - before.externalMinor, creditMinor: after.creditMinor - before.creditMinor })
    }
    const amountMinor = allocated.reduce((sum, item) => sum + item.amountMinor, 0n)
    const externalMinor = allocated.reduce((sum, item) => sum + item.externalMinor, 0n)
    const creditMinor = allocated.reduce((sum, item) => sum + item.creditMinor, 0n)
    integrity(amountMinor > 0n && amountMinor <= purchase.total && amountMinor === externalMinor + creditMinor)
    const original = await claimRefundIntentInTx(scoped, input.orderId, amountMinor)
    const units = new Map((await scoped.select({ id: orderLine.id, qty: orderLine.qty }).from(orderLine)
      .where(eq(orderLine.orderId, input.orderId))).map(line => [line.id, line.qty]))
    // As many units as the money for the item has paid back, and the last one only with the last of its price.
    const paidBack = (minor: bigint, total: bigint, qty: number) => minor === 0n ? 0 : Math.min(qty - 1, Number((minor + 1n) * BigInt(qty) / total))
    const lines: Record<string, { qty: number; amount: string }> = {}
    for (const { itemId, amountMinor: amount } of allocated) {
      const item = byId.get(itemId)!
      if (item.orderLineId === null) continue
      const qty = units.get(item.orderLineId) ?? 1
      const after = item.refundedMinor + amount
      // The last one names all units, because refunds from before this version named none. More than the line has count as all.
      const counted = after === item.totalMinor ? qty : paidBack(after, item.totalMinor, qty) - paidBack(item.refundedMinor, item.totalMinor, qty)
      lines[item.orderLineId] = { qty: counted, amount: amount.toString() }
    }
    const [marked] = await scoped.update(refundIntent).set({ financeManaged: true, lines })
      .where(and(eq(refundIntent.id, original.intentId), eq(refundIntent.orderId, input.orderId), eq(refundIntent.status, 'pending'), eq(refundIntent.financeManaged, false)))
      .returning({ id: refundIntent.id })
    integrity(marked?.id === original.intentId)
    const now = await databaseNow(scoped)
    const [claimed] = await scoped.insert(orderFinanceRefund).values({ id: original.intentId, orderId: input.orderId,
      operationId: input.operationId, requestHash, actorUserId: actor.userId ?? null, actorVendorId: actor.vendorId ?? null,
      actorIsAdmin: actor.isAdmin, currency: finance.currency, provider: externalMinor === 0n ? null : finance.provider,
      amountMinor, externalMinor, creditMinor, createdAt: now, updatedAt: now }).returning()
    integrity(claimed !== undefined)
    await scoped.insert(orderFinanceRefundItem).values(allocated.map((item, position) => ({ refundId: claimed.id, position, ...item })))
    return refundView(scoped, claimed)
  }))
}
