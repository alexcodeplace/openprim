import { and, asc, eq, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm'
import type { PostgresTransaction } from '@openprim/db'
import { order } from '@openprim/commerce-orders'
import { orderFinance } from '@openprim/commerce-orders/finance'
import { inventoryItem, stockReservation } from '@openprim/commerce-inventory'
import type { StockCommitmentReader } from '@openprim/commerce-inventory/commitments'
import { promo, promoReservation, type CheckPromoInput } from '@openprim/commerce-promotions'
import type { ProgramPurchaseReader } from '@openprim/affiliate/conversions'
import { manualShipment } from '@openprim/commerce-fulfillment/manual'
import { shipment } from '@openprim/commerce-fulfillment'
import { ledgerAccounts, accountReservations } from '@openprim/ledger/accounts'
import { purchaseSession, type PurchaseDbSchema } from './schema.js'
import type { PurchaseComposition } from './types.js'
import { PurchaseError, integrity } from './errors.js'
import { creditFunding, lineRows, lockSession, snapshot, type PurchaseSnapshot, type SessionRow } from './rows.js'
import { confirmationReference, stockHolder } from './keys.js'

const PAID_STATES = ['paid', 'fulfilled', 'completed', 'partially_refunded', 'refunded', 'unfulfillable'] as const
function sourceState(row: SessionRow): 'draft' | 'committed' | 'unknown' | 'paid' | 'cancelled' {
  return row.state === 'preparing' || row.state === 'ready' ? 'draft' : row.state
}
export async function firstPurchase<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, row: SessionRow, paidAt: Date | null): Promise<boolean | null> {
  const [prior] = await tx.select({ id: order.id }).from(order).leftJoin(orderFinance, eq(orderFinance.orderId, order.id))
    .where(and(eq(order.buyerUserId, row.buyerUserId), row.orderId === null ? undefined : ne(order.id, row.orderId), inArray(order.status, [...PAID_STATES]),
      paidAt === null ? undefined : or(eq(order.financeManaged, false), isNull(orderFinance.paidAt), lt(orderFinance.paidAt, paidAt),
        and(eq(orderFinance.paidAt, paidAt), row.orderId === null ? sql`true` : lt(order.id, row.orderId))))).limit(1)
  if (prior) return false
  const [unknown] = await tx.select({ id: order.id }).from(order).where(and(eq(order.buyerUserId, row.buyerUserId),
    row.orderId === null ? undefined : ne(order.id, row.orderId), eq(order.status, 'charging'),
    or(lt(order.createdAt, row.createdAt), and(eq(order.createdAt, row.createdAt), row.orderId === null ? sql`true` : lt(order.id, row.orderId))))).limit(1)
  return unknown ? null : true
}
/** Whether the buyer has bought something else, or is paying for it. */
async function hasOtherPurchase<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, row: SessionRow): Promise<boolean> {
  const [other] = await tx.select({ id: order.id }).from(order).where(and(eq(order.buyerUserId, row.buyerUserId),
    row.orderId === null ? undefined : ne(order.id, row.orderId), inArray(order.status, ['charging', ...PAID_STATES]))).limit(1)
  return other !== undefined
}
/** What the promotions package has to know about this purchase. */
export async function promotionQuestion<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, row: SessionRow, isMember: boolean): Promise<Omit<CheckPromoInput, 'code' | 'vendorId'>> {
  const lines = await lineRows(tx, row.id)
  return { userId: row.buyerUserId, isMember, isFirstPurchase: !(await hasOtherPurchase(tx, row)),
    cart: { currency: row.currency, lines: lines.map(line => ({ lineId: line.variantId, unitPrice: line.unitAmountMinor, qty: line.quantity,
      vendorId: line.vendorId, productId: line.productId, categoryIds: [...line.categoryIds], tags: [...line.tags] })) } }
}
/** The buyer may have bought something else since the discount for a first purchase was given. */
export async function assertPromotionStillFits<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, row: SessionRow): Promise<void> {
  if (row.promotionReservationId === null) return
  const [campaign] = await tx.select({ eligibility: promo.eligibility, state: promoReservation.state }).from(promoReservation)
    .innerJoin(promo, eq(promo.id, promoReservation.promoId)).where(eq(promoReservation.id, row.promotionReservationId))
  integrity(campaign !== undefined)
  // Somebody else may have the use by now.
  if (campaign.state === 'released') throw new PurchaseError('PURCHASE_UNAVAILABLE', 'promotion', 'quota_exhausted')
  if (campaign.eligibility.firstPurchaseOnly && await hasOtherPurchase(tx, row)) throw new PurchaseError('PURCHASE_UNAVAILABLE', 'promotion', 'not_first_purchase')
}
export function stockReader<S extends PurchaseDbSchema>(deps: PurchaseComposition<S>, purchaseId: string): StockCommitmentReader<S> {
  return { async readCommitment(tx, target) {
    if (target.holderRef !== stockHolder(purchaseId)) return null
    const { row } = await lockSession(tx, deps, purchaseId)
    const source = await snapshot(tx, row)
    const line = source.lines.find(line => line.stockReservationId === target.reservationId)
    if (!line) return null
    if (row.state === 'paid') integrity(source.finance.status === 'paid' && source.finance.paidAt?.getTime() === row.paidAt?.getTime())
    return { reservationId: target.reservationId, holderRef: target.holderRef, skuId: line.variantId, qty: line.quantity, state: sourceState(row) }
  } }
}
/** Hold all cross-owner resources in the same order before entering account or source effect bodies. */
export async function lockOriginalReservations<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, source: PurchaseSnapshot): Promise<void> {
  const sorted = source.lines.slice().sort((a, b) => a.variantId.localeCompare(b.variantId))
  for (const line of sorted) {
    const [item] = await tx.select().from(inventoryItem).where(eq(inventoryItem.skuId, line.variantId)).for('update')
    integrity(item !== undefined && item.vendorId === line.vendorId)
    const [held] = await tx.select().from(stockReservation).where(and(eq(stockReservation.id, line.stockReservationId!),
      eq(stockReservation.holderRef, stockHolder(source.row.id)))).for('update')
    integrity(held !== undefined && held.skuId === line.variantId && held.qty === line.quantity)
  }
  if (source.row.promotionReservationId !== null) {
    const [reservation] = await tx.select().from(promoReservation).where(eq(promoReservation.id, source.row.promotionReservationId))
    integrity(reservation !== undefined && reservation.checkoutId === source.row.id && reservation.userId === source.row.buyerUserId)
    const [campaign] = await tx.select({ id: promo.id }).from(promo).where(eq(promo.id, reservation.promoId)).for('update')
    integrity(campaign !== undefined)
  }
}
export async function assertOriginalCreditReady<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, source: PurchaseSnapshot): Promise<void> {
  const funding = creditFunding(source)
  if (!funding) return
  const [account] = await tx.select().from(ledgerAccounts).where(and(eq(ledgerAccounts.id, funding.accountId), eq(ledgerAccounts.ownerRef, funding.ownerRef))).for('update')
  const [reservation] = await tx.select().from(accountReservations).where(and(eq(accountReservations.id, funding.reservationId), eq(accountReservations.accountId, funding.accountId)))
  if (!account || !reservation || account.status !== 'active' || account.currency !== source.row.currency
    || !source.row.marketConfig.creditPurposes.includes(account.purpose) || reservation.state !== 'reserved' || reservation.use !== 'purchase'
    || reservation.restoredMinor !== 0n || reservation.amountMinor !== funding.amountMinor) throw new PurchaseError('PURCHASE_CONFLICT', 'credit')
}
export function programReader<S extends PurchaseDbSchema>(deps: PurchaseComposition<S>): ProgramPurchaseReader<S> {
  return { async readPurchase(tx, orderId, programKey) {
    const [identity] = await tx.select({ id: purchaseSession.id }).from(purchaseSession).where(eq(purchaseSession.orderId, orderId)).limit(1)
    if (!identity) return null
    const { row } = await lockSession(tx, deps, identity.id)
    const source = await snapshot(tx, row, row.state !== 'preparing')
    const program = source.programs.find(item => item.programKey === programKey)
    if (!program) return null
    const paid = row.state === 'paid'
    if (paid) integrity(source.finance.status === 'paid' && source.finance.paidAt?.getTime() === row.paidAt?.getTime())
    const [root] = await tx.select({ chargeRef: order.chargeRef }).from(order).where(eq(order.id, orderId))
    integrity(root !== undefined)
    let confirmedAt: Date | null = null, confirmationRef: string | null = null
    if (paid && source.deliveries.every(item => item.shipmentId !== null)) {
      const proofs = await tx.select({ id: manualShipment.shipmentId, confirmedAt: manualShipment.confirmedAt, status: shipment.status })
        .from(manualShipment).innerJoin(shipment, eq(shipment.id, manualShipment.shipmentId)).where(and(eq(manualShipment.orderId, orderId),
          inArray(manualShipment.shipmentId, source.deliveries.map(item => item.shipmentId!)))).orderBy(asc(manualShipment.shipmentId))
      if (proofs.length === source.deliveries.length && proofs.every(item => item.confirmedAt !== null && ['confirmed', 'picked_up'].includes(item.status))) {
        confirmedAt = new Date(Math.max(...proofs.map(item => item.confirmedAt!.getTime())))
        confirmationRef = await confirmationReference(proofs.map(item => ({ id: item.id, confirmedAt: item.confirmedAt! })))
      }
    }
    return { checkoutId: orderId, buyerUserId: row.buyerUserId, currency: row.currency, state: sourceState(row), createdAt: new Date(row.createdAt),
      paidAt: paid ? source.finance.paidAt : null, paymentRef: paid ? root.chargeRef : null, confirmedAt, confirmationRef,
      firstPaidPurchase: await firstPurchase(tx, row, paid ? source.finance.paidAt : null),
      rewardBudgetMinor: source.budgets.filter(item => item.programKey === programKey).reduce((sum, item) => sum + item.amountMinor, 0n),
      lines: source.lines.map(line => {
        const item = source.finance.items.find(item => item.id === line.variantId)!
        return { lineId: line.variantId, productId: line.productId, vendorId: line.vendorId, vendorOwnerUserId: line.vendorOwnerUserId,
          netMinor: item.originalNetMinor - item.discountNetMinor, refundedNetMinor: paid ? item.refundedNetMinor : 0n }
      }) }
  } }
}
