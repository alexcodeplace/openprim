import { and, eq, isNull } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import { claimForCharge, failOrder } from '@openprim/commerce-orders'
import { recordOrderPayment } from '@openprim/commerce-orders/finance'
import { commitStockReservation, reconcileStockReservation } from '@openprim/commerce-inventory/commitments'
import { commitPromotion, reconcilePromotion } from '@openprim/commerce-promotions/lifecycle'
import { restoreAccountFunds } from '@openprim/ledger/accounts'
import { createManualShipment } from '@openprim/commerce-fulfillment/manual'
import { purchaseDelivery, type PurchaseDbSchema } from './schema.js'
import type { PurchaseActor, PurchaseChargeDispatch, PurchaseComposition, PurchaseOutcome, PurchaseView } from './types.js'
import { clock, creditFunding, lockSession, snapshot, updateSession, view, type PurchaseSnapshot, type SessionRow } from './rows.js'
import { assertOriginalCreditReady, lockOriginalReservations, promotionReader, stockReader } from './sources.js'
import { composition } from './config.js'
import { eligible } from './catalog.js'
import { publishEvent } from './events.js'
import { creditCancellationKey, shipmentOperation, stockHolder } from './keys.js'
import { PurchaseError, integrity, safely } from './errors.js'
import * as v from './validate.js'

async function reconcileHolds<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, deps: PurchaseComposition<S>, source: PurchaseSnapshot): Promise<void> {
  for (const line of source.lines.slice().sort((a, b) => a.variantId.localeCompare(b.variantId))) {
    await reconcileStockReservation(tx, stockReader(deps, source.row.id), { reservationId: line.stockReservationId!, holderRef: stockHolder(source.row.id) })
  }
  if (source.row.promotionReservationId !== null) await reconcilePromotion(tx, promotionReader(deps), {
    reservationId: source.row.promotionReservationId, checkoutId: source.row.id, userId: source.row.buyerUserId,
  })
}
/** Exactly one caller receives a provider request; a duplicate/uncertain attempt never reauthorizes a charge. */
export async function claimPurchaseCharge<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, depsValue: PurchaseComposition<S>, actorValue: PurchaseActor,
  purchaseId: string): Promise<PurchaseChargeDispatch | null> {
  getTransactionIdentity(tx)
  const actor = v.actor(actorValue), id = v.uuid(purchaseId, 'purchaseId'), deps = composition(depsValue)
  return safely(() => tx.transaction(async scoped => {
    const context = await lockSession(scoped, deps, id, actor.userId)
    const source = await snapshot(scoped, context.row)
    if (context.row.state !== 'ready') return null
    const now = await clock(scoped)
    if (context.row.expiresAt <= now) throw new PurchaseError('PURCHASE_EXPIRED')
    if (context.customer.status !== 'active') throw new PurchaseError('PURCHASE_UNAVAILABLE', 'customer')
    await eligible(scoped, deps, source, now)
    await lockOriginalReservations(scoped, source)
    await assertOriginalCreditReady(scoped, source)
    integrity(context.row.orderId !== null && source.finance.status === 'unpaid')
    const claimed = await claimForCharge(scoped, context.row.orderId)
    integrity(claimed.status === 'charging' && claimed.total === source.finance.totalMinor)
    const row = await updateSession(scoped, context.row, { state: 'committed', committedAt: now })
    for (const line of source.lines.slice().sort((a, b) => a.variantId.localeCompare(b.variantId))) {
      await commitStockReservation(scoped, stockReader(deps, id), { reservationId: line.stockReservationId!, holderRef: stockHolder(id) })
    }
    if (row.promotionReservationId !== null) await commitPromotion(scoped, promotionReader(deps), {
      reservationId: row.promotionReservationId, checkoutId: id, userId: row.buyerUserId,
    })
    integrity(source.finance.externalMinor <= v.MAX_CASH)
    return { purchaseId: id, orderId: row.orderId!, provider: source.finance.provider,
      request: source.finance.externalMinor === 0n ? null : { chargeKey: source.finance.chargeKey, amount: Number(source.finance.externalMinor), currency: source.finance.currency } }
  }))
}
async function cancel<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, deps: PurchaseComposition<S>, source: PurchaseSnapshot,
  cancellationSource: 'ready' | 'account' | 'provider', code: string): Promise<PurchaseView> {
  integrity(source.finance.status === 'unpaid' && source.row.orderId !== null)
  await lockOriginalReservations(tx, source)
  const row = await updateSession(tx, source.row, { state: 'cancelled', cancellationSource, cancellationCode: code })
  await reconcileHolds(tx, deps, { ...source, row })
  const funding = creditFunding(source)
  if (funding) await restoreAccountFunds(tx, { ...funding, operationId: creditCancellationKey(row.id), amountMinor: funding.amountMinor, currency: row.currency })
  if (source.row.state === 'ready') await claimForCharge(tx, row.orderId!)
  await failOrder(tx, row.orderId!, code)
  return view(tx, row)
}
/** Only an uncommitted buyer promise may be cancelled without verified provider evidence. */
export async function cancelReadyPurchase<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, depsValue: PurchaseComposition<S>, actorValue: PurchaseActor,
  purchaseId: string): Promise<PurchaseView> {
  getTransactionIdentity(tx)
  const actor = v.actor(actorValue), id = v.uuid(purchaseId, 'purchaseId'), deps = composition(depsValue)
  return safely(() => tx.transaction(async scoped => {
    const { row } = await lockSession(scoped, deps, id, actor.userId)
    const source = await snapshot(scoped, row)
    if (row.state === 'cancelled') return view(scoped, row)
    if (row.state !== 'ready') throw new PurchaseError('PURCHASE_INVALID_STATE')
    return cancel(scoped, deps, source, 'ready', 'BUYER_CANCELLED')
  }))
}
async function shipments<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, source: PurchaseSnapshot): Promise<void> {
  for (const delivery of source.deliveries) {
    integrity(delivery.shipmentId === null)
    const created = await createManualShipment(tx, { userId: source.row.buyerUserId, isAdmin: true }, {
      orderId: source.row.orderId!, operationId: shipmentOperation(delivery.vendorId),
      lineIds: source.lines.filter(line => line.vendorId === delivery.vendorId).map(line => line.orderLineId!),
      method: delivery.method, address: delivery.address,
      ...(delivery.pickupLocationId === null ? {} : { pickupLocationId: delivery.pickupLocationId }),
    })
    integrity(created.vendorId === delivery.vendorId && created.shipment.orderId === source.row.orderId)
    const [saved] = await tx.update(purchaseDelivery).set({ shipmentId: created.shipment.id }).where(and(
      eq(purchaseDelivery.purchaseId, source.row.id), eq(purchaseDelivery.vendorId, delivery.vendorId), isNull(purchaseDelivery.shipmentId))).returning({ id: purchaseDelivery.shipmentId })
    integrity(saved?.id === created.shipment.id)
  }
}
function checkPending(source: PurchaseSnapshot, outcome: Extract<PurchaseOutcome, { kind: 'pending' }>): void {
  if (source.finance.externalMinor === 0n || outcome.amountMinor !== source.finance.externalMinor || outcome.currency !== source.finance.currency
    || outcome.provider !== source.finance.provider || (source.row.providerRef !== null && source.row.providerRef !== outcome.providerRef)) {
    throw new PurchaseError('PURCHASE_CONFLICT')
  }
  // PayPal gives a payment its own ID when it takes the money, so its order's ID never matches `paid`. A saved reference stays valid.
  if (outcome.provider === 'paypal' && source.row.providerRef === null) {
    throw new PurchaseError('PURCHASE_INVALID_INPUT', 'outcome.kind', "Record a PayPal payment as 'unknown' until PayPal has the money, then as 'paid'")
  }
}
/** Verified provider outcomes settle original owner records atomically; exceptions are not cancellations. */
export async function recordPurchaseOutcome<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, depsValue: PurchaseComposition<S>, purchaseId: string,
  outcomeValue: PurchaseOutcome): Promise<PurchaseView> {
  getTransactionIdentity(tx)
  const id = v.uuid(purchaseId, 'purchaseId'), outcome = v.outcome(outcomeValue), deps = composition(depsValue)
  return safely(() => tx.transaction(async scoped => {
    const { row } = await lockSession(scoped, deps, id)
    const source = await snapshot(scoped, row)
    if (row.state === 'ready' || row.state === 'preparing') throw new PurchaseError('PURCHASE_INVALID_STATE')
    if (outcome.kind === 'pending') {
      checkPending(source, outcome)
      if (row.state === 'paid') return view(scoped, row)
      if (row.state === 'cancelled') throw new PurchaseError('PURCHASE_CONFLICT')
      return view(scoped, await updateSession(scoped, row, { state: 'committed', providerRef: outcome.providerRef }))
    }
    if (outcome.kind === 'unknown') {
      if (row.state === 'paid' || row.state === 'cancelled') return view(scoped, row)
      return view(scoped, await updateSession(scoped, row, { state: 'unknown' }))
    }
    if (outcome.kind === 'cancelled') {
      if (row.state === 'paid' || (source.finance.externalMinor === 0n ? outcome.source !== 'account'
        : outcome.source !== 'provider' || outcome.provider !== source.finance.provider)) throw new PurchaseError('PURCHASE_CONFLICT')
      if (row.state === 'cancelled') {
        if (row.cancellationSource !== outcome.source || row.cancellationCode !== outcome.code) throw new PurchaseError('PURCHASE_CONFLICT')
        return view(scoped, row)
      }
      return cancel(scoped, deps, source, outcome.source, outcome.code)
    }
    if (row.state === 'cancelled') throw new PurchaseError('PURCHASE_CONFLICT')
    if (outcome.evidence.kind === 'provider' && (row.providerRef !== null && row.providerRef !== outcome.evidence.providerRef
      // Providers report whole seconds, so a payment made in the second of the commit counts as after it.
      || row.committedAt === null || outcome.evidence.settledAt.getTime() < Math.floor(row.committedAt.getTime() / 1000) * 1000)) throw new PurchaseError('PURCHASE_CONFLICT')
    // Recorded as the time of the commit then, the same on every delivery, because a payment is never older than its purchase.
    const evidence = outcome.evidence.kind === 'provider' && row.committedAt !== null && outcome.evidence.settledAt < row.committedAt
      ? { ...outcome.evidence, settledAt: new Date(row.committedAt) } : outcome.evidence
    if (row.state === 'paid') {
      await recordOrderPayment(scoped, row.orderId!, evidence)
      return view(scoped, row)
    }
    await lockOriginalReservations(scoped, source)
    const finance = await recordOrderPayment(scoped, row.orderId!, evidence)
    integrity(finance.status === 'paid' && finance.paidAt !== null)
    const paid = await updateSession(scoped, row, { state: 'paid', paidAt: finance.paidAt, providerRef: finance.providerRef })
    await reconcileHolds(scoped, deps, { ...source, row: paid, finance })
    await shipments(scoped, { ...source, row: paid, finance })
    await publishEvent(scoped, await snapshot(scoped, paid), { kind: 'paid' })
    return view(scoped, paid)
  }))
}
