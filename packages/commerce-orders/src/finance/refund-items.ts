import { and, eq, inArray } from 'drizzle-orm'
import type { PostgresTransaction } from '@openprim/db'
import { orderFinanceItem, orderFinanceRefund, orderFinanceRefundItem, type OrderFinanceSchema } from './schema.js'
import { ACTIVE_REFUNDS, integrity, itemView, loadItems, refundItems, type ItemRow, type RefundRow } from './rows.js'
import { cumulativeRefundTargets, type RefundTargets } from './allocation.js'

interface ItemSettlement { original: ItemRow; target: RefundTargets }
/** An immutable claim may settle only the same still-available original component principal. */
export async function prepareRefundItems<S extends OrderFinanceSchema>(tx: PostgresTransaction<S>, refund: RefundRow): Promise<ItemSettlement[]> {
  const owned = new Map((await loadItems(tx, refund.orderId)).map(item => [item.itemId, item]))
  const claim = await refundItems(tx, refund.id)
  const prepared: ItemSettlement[] = []
  for (const delta of claim) {
    const original = owned.get(delta.itemId)
    integrity(original !== undefined && delta.amountMinor <= original.totalMinor - original.refundedMinor)
    const before = cumulativeRefundTargets(original, original.refundedMinor)
    const target = cumulativeRefundTargets(original, original.refundedMinor + delta.amountMinor)
    integrity(target.vendorMinor - before.vendorMinor === delta.vendorMinor && target.taxMinor - before.taxMinor === delta.taxMinor
      && target.netMinor - before.netMinor === delta.netMinor && target.externalMinor - before.externalMinor === delta.externalMinor
      && target.creditMinor - before.creditMinor === delta.creditMinor)
    prepared.push({ original, target })
  }
  return prepared
}
export async function applyRefundItems<S extends OrderFinanceSchema>(tx: PostgresTransaction<S>, orderId: string, prepared: ItemSettlement[]): Promise<void> {
  for (const { original, target } of prepared) {
    const [updated] = await tx.update(orderFinanceItem).set({ refundedMinor: target.amountMinor, refundedVendorMinor: target.vendorMinor,
      refundedTaxMinor: target.taxMinor, refundedNetMinor: target.netMinor, refundedExternalMinor: target.externalMinor,
      refundedCreditMinor: target.creditMinor })
      .where(and(eq(orderFinanceItem.orderId, orderId), eq(orderFinanceItem.itemId, original.itemId),
        eq(orderFinanceItem.refundedMinor, original.refundedMinor))).returning()
    integrity(updated !== undefined && updated.refundedMinor === target.amountMinor && updated.refundedVendorMinor === target.vendorMinor
      && updated.refundedTaxMinor === target.taxMinor && updated.refundedNetMinor === target.netMinor
      && updated.refundedExternalMinor === target.externalMinor && updated.refundedCreditMinor === target.creditMinor
      && updated.totalMinor === original.totalMinor && updated.externalMinor === original.externalMinor && updated.creditMinor === original.creditMinor
      && updated.vendorId === original.vendorId && updated.orderLineId === original.orderLineId)
    itemView(updated)
  }
}
/**
 * Takes a refund that failed off its items, so that they can be refunded again. An open refund gets its shares anew, because they are
 * counted on top of what was refunded before. Only for a purchase without credit, where a refund keeps its amount in cash.
 */
export async function releaseRefundItems<S extends OrderFinanceSchema>(tx: PostgresTransaction<S>, refund: RefundRow): Promise<void> {
  const owned = new Map((await loadItems(tx, refund.orderId)).map(item => [item.itemId, item]))
  const released = (await refundItems(tx, refund.id)).map(({ itemId, amountMinor }): ItemSettlement => {
    const original = owned.get(itemId)
    integrity(original !== undefined && amountMinor <= original.refundedMinor)
    return { original, target: cumulativeRefundTargets(original, original.refundedMinor - amountMinor) }
  })
  await applyRefundItems(tx, refund.orderId, released)
  const [open] = await tx.select({ id: orderFinanceRefund.id }).from(orderFinanceRefund)
    .where(and(eq(orderFinanceRefund.orderId, refund.orderId), inArray(orderFinanceRefund.state, [...ACTIVE_REFUNDS])))
  if (!open) return
  for (const claim of await refundItems(tx, open.id)) {
    const item = released.find(({ original }) => original.itemId === claim.itemId)
    if (!item) continue
    const before = item.target, after = cumulativeRefundTargets(item.original, before.amountMinor + claim.amountMinor)
    const [updated] = await tx.update(orderFinanceRefundItem).set({ vendorMinor: after.vendorMinor - before.vendorMinor,
      taxMinor: after.taxMinor - before.taxMinor, netMinor: after.netMinor - before.netMinor })
      .where(and(eq(orderFinanceRefundItem.refundId, open.id), eq(orderFinanceRefundItem.itemId, claim.itemId))).returning({ itemId: orderFinanceRefundItem.itemId })
    integrity(updated !== undefined)
  }
}
