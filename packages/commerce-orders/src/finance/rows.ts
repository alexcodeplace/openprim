import { and, asc, eq, sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { order, refundIntent } from '../schema.js'
import { orderFinance, orderFinanceItem, orderFinanceRefund, orderFinanceRefundItem, type OrderFinanceSchema } from './schema.js'
import { OrderFinanceError } from './errors.js'
import type { OrderFinance, OrderFinanceItem, OrderFinanceRefund, OrderFinanceRefundItem } from './types.js'
import { MAX_CASH, MAX_MINOR } from './validate.js'
import { cumulativeRefundTargets } from './allocation.js'
import { internalAccountPaymentRef, internalAccountRefundRef } from './keys.js'

export type OrderRow = typeof order.$inferSelect
export type FinanceRow = typeof orderFinance.$inferSelect
export type ItemRow = typeof orderFinanceItem.$inferSelect
export type RefundRow = typeof orderFinanceRefund.$inferSelect
export type RefundItemRow = typeof orderFinanceRefundItem.$inferSelect
export const ACTIVE_REFUNDS = ['ready', 'submitting', 'pending', 'unknown'] as const
export const REFUNDABLE = ['paid', 'fulfilled', 'completed', 'partially_refunded', 'unfulfillable'] as const
export function integrity(condition: boolean): asserts condition {
  if (!condition) throw new OrderFinanceError('ORDER_FINANCE_INTEGRITY')
}
function storedMoney(value: bigint): void { integrity(typeof value === 'bigint' && value >= 0n && value <= MAX_MINOR) }
export async function databaseNow<S extends OrderFinanceSchema>(q: Querier<S>): Promise<Date> {
  const raw: unknown = await q.execute(sql`SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::text AS now`)
  const rows: unknown = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? (raw as { rows?: unknown }).rows : undefined
  integrity(Array.isArray(rows) && rows.length === 1)
  const value = rows[0] as { now?: unknown }
  integrity(typeof value?.now === 'string' && /^-?\d{1,16}$/.test(value.now))
  const millis = Number(value.now), now = new Date(millis)
  integrity(Number.isSafeInteger(millis) && Number.isFinite(now.getTime()))
  return now
}
export async function loadOrder<S extends OrderFinanceSchema>(q: Querier<S>, id: string, lock = false): Promise<OrderRow> {
  const query = q.select().from(order).where(eq(order.id, id)).limit(1)
  const [row] = await (lock ? query.for('update') : query)
  if (!row) throw new OrderFinanceError('ORDER_FINANCE_NOT_FOUND')
  return row
}
export async function loadFinance<S extends OrderFinanceSchema>(q: Querier<S>, orderId: string, lock = false): Promise<FinanceRow> {
  const query = q.select().from(orderFinance).where(eq(orderFinance.orderId, orderId)).limit(1)
  const [row] = await (lock ? query.for('update') : query)
  if (!row) throw new OrderFinanceError('ORDER_FINANCE_NOT_FOUND')
  return row
}
export function itemView(row: ItemRow): OrderFinanceItem {
  for (const value of [row.originalNetMinor, row.discountNetMinor, row.taxMinor, row.platformTaxMinor, row.vendorShareMinor,
    row.rewardBudgetMinor, row.totalMinor, row.externalMinor, row.creditMinor, row.refundedMinor, row.refundedVendorMinor,
    row.refundedTaxMinor, row.refundedNetMinor, row.refundedExternalMinor, row.refundedCreditMinor]) storedMoney(value)
  integrity(row.discountNetMinor <= row.originalNetMinor && row.totalMinor === row.originalNetMinor - row.discountNetMinor + row.taxMinor
    && row.externalMinor + row.creditMinor === row.totalMinor && row.vendorShareMinor <= row.totalMinor
    && row.platformTaxMinor <= row.taxMinor && row.vendorShareMinor >= row.taxMinor - row.platformTaxMinor
    && row.rewardBudgetMinor <= row.totalMinor - row.vendorShareMinor - row.platformTaxMinor
    && (row.vendorId !== null || row.vendorShareMinor === 0n) && (row.orderLineId !== null || row.discountNetMinor === 0n))
  integrity(row.refundedMinor <= row.totalMinor && row.refundedVendorMinor <= row.vendorShareMinor
    && row.refundedTaxMinor <= row.taxMinor && row.refundedNetMinor <= row.originalNetMinor - row.discountNetMinor
    && row.refundedTaxMinor + row.refundedNetMinor === row.refundedMinor && row.refundedExternalMinor <= row.externalMinor
    && row.refundedCreditMinor <= row.creditMinor && row.refundedExternalMinor + row.refundedCreditMinor === row.refundedMinor)
  const targets = cumulativeRefundTargets(row, row.refundedMinor)
  integrity(targets.vendorMinor === row.refundedVendorMinor && targets.taxMinor === row.refundedTaxMinor
    && targets.netMinor === row.refundedNetMinor && targets.externalMinor === row.refundedExternalMinor && targets.creditMinor === row.refundedCreditMinor)
  return { id: row.itemId, orderLineId: row.orderLineId, vendorId: row.vendorId, originalNetMinor: row.originalNetMinor,
    discountNetMinor: row.discountNetMinor, taxMinor: row.taxMinor, platformTaxMinor: row.platformTaxMinor,
    vendorShareMinor: row.vendorShareMinor, rewardBudgetMinor: row.rewardBudgetMinor,
    rate: { basisPoints: row.rateBasisPoints, jurisdiction: row.rateJurisdiction, ruleRef: row.rateRuleRef },
    totalMinor: row.totalMinor, externalMinor: row.externalMinor, creditMinor: row.creditMinor,
    refundedMinor: row.refundedMinor, refundedVendorMinor: row.refundedVendorMinor, refundedTaxMinor: row.refundedTaxMinor,
    refundedNetMinor: row.refundedNetMinor, refundedExternalMinor: row.refundedExternalMinor, refundedCreditMinor: row.refundedCreditMinor }
}
export async function loadItems<S extends OrderFinanceSchema>(q: Querier<S>, orderId: string): Promise<ItemRow[]> {
  const rows = await q.select().from(orderFinanceItem).where(eq(orderFinanceItem.orderId, orderId)).orderBy(asc(orderFinanceItem.position))
  integrity(rows.length > 0 && rows.length <= 512)
  for (const [position, row] of rows.entries()) { integrity(row.position === position); itemView(row) }
  return rows
}
export async function financeView<S extends OrderFinanceSchema>(q: Querier<S>, row: FinanceRow): Promise<OrderFinance> {
  storedMoney(row.totalMinor); storedMoney(row.externalMinor); storedMoney(row.creditMinor)
  integrity(row.externalMinor <= MAX_CASH && row.externalMinor + row.creditMinor === row.totalMinor)
  const items = (await loadItems(q, row.orderId)).map(itemView)
  integrity(items.reduce((sum, item) => sum + item.totalMinor, 0n) === row.totalMinor
    && items.reduce((sum, item) => sum + item.creditMinor, 0n) === row.creditMinor
    && items.reduce((sum, item) => sum + item.externalMinor, 0n) === row.externalMinor)
  integrity(row.status === 'paid' || row.status === 'unpaid')
  integrity(row.status === 'paid' ? row.paidAt instanceof Date && (row.externalMinor === 0n ? row.providerRef === null : typeof row.providerRef === 'string' && row.providerRef.length > 0)
    : row.paidAt === null && row.providerRef === null)
  return { orderId: row.orderId, currency: row.currency, chargeKey: row.chargeKey, provider: row.provider,
    externalMinor: row.externalMinor, creditMinor: row.creditMinor, totalMinor: row.totalMinor, status: row.status,
    providerRef: row.providerRef, paidAt: row.paidAt === null ? null : new Date(row.paidAt), items }
}
export function refundItemView(row: RefundItemRow): OrderFinanceRefundItem {
  for (const value of [row.amountMinor, row.vendorMinor, row.netMinor, row.taxMinor, row.externalMinor, row.creditMinor]) storedMoney(value)
  integrity(row.amountMinor > 0n && row.vendorMinor <= row.amountMinor && row.netMinor + row.taxMinor === row.amountMinor
    && row.externalMinor + row.creditMinor === row.amountMinor)
  return { itemId: row.itemId, amountMinor: row.amountMinor, vendorMinor: row.vendorMinor, netMinor: row.netMinor,
    taxMinor: row.taxMinor, externalMinor: row.externalMinor, creditMinor: row.creditMinor }
}
export async function refundItems<S extends OrderFinanceSchema>(q: Querier<S>, refundId: string): Promise<RefundItemRow[]> {
  const rows = await q.select().from(orderFinanceRefundItem).where(eq(orderFinanceRefundItem.refundId, refundId)).orderBy(asc(orderFinanceRefundItem.position))
  integrity(rows.length > 0 && rows.length <= 256)
  for (const [position, row] of rows.entries()) { integrity(row.position === position); refundItemView(row) }
  return rows
}
export async function refundView<S extends OrderFinanceSchema>(q: Querier<S>, row: RefundRow): Promise<OrderFinanceRefund> {
  const items = (await refundItems(q, row.id)).map(refundItemView)
  integrity(items.reduce((sum, item) => sum + item.amountMinor, 0n) === row.amountMinor
    && items.reduce((sum, item) => sum + item.externalMinor, 0n) === row.externalMinor
    && items.reduce((sum, item) => sum + item.creditMinor, 0n) === row.creditMinor)
  integrity(['ready', 'submitting', 'pending', 'unknown', 'executed', 'failed'].includes(row.state))
  return { id: row.id, orderId: row.orderId, state: row.state, currency: row.currency, amountMinor: row.amountMinor,
    externalMinor: row.externalMinor, creditMinor: row.creditMinor, providerRef: row.providerRef, errorCode: row.errorCode, items }
}
export async function refundContext<S extends OrderFinanceSchema>(q: Querier<S>, refundId: string) {
  const [identity] = await q.select({ orderId: orderFinanceRefund.orderId }).from(orderFinanceRefund).where(eq(orderFinanceRefund.id, refundId)).limit(1)
  if (!identity) throw new OrderFinanceError('ORDER_FINANCE_NOT_FOUND')
  const purchase = await loadOrder(q, identity.orderId, true)
  const finance = await loadFinance(q, purchase.id, true)
  const [refund] = await q.select().from(orderFinanceRefund).where(and(eq(orderFinanceRefund.id, refundId), eq(orderFinanceRefund.orderId, purchase.id))).for('update')
  const [intent] = await q.select().from(refundIntent).where(and(eq(refundIntent.id, refundId), eq(refundIntent.orderId, purchase.id))).for('update')
  integrity(purchase.financeManaged && finance.status === 'paid' && refund !== undefined && intent !== undefined && intent.financeManaged)
  integrity(purchase.currency === finance.currency && purchase.total === finance.totalMinor
    && purchase.chargeRef === (finance.providerRef ?? internalAccountPaymentRef(purchase.id)))
  integrity(['ready', 'submitting', 'pending', 'unknown', 'executed', 'failed'].includes(refund.state))
  integrity(intent.amount === refund.amountMinor && refund.currency === finance.currency
    && (refund.externalMinor === 0n ? refund.provider === null : refund.provider === finance.provider))
  integrity(intent.status === (refund.state === 'executed' ? 'executed' : refund.state === 'failed' ? 'failed' : 'pending'))
  // A refund that failed keeps the provider's ID in its intent, so that a late message about it is recognized.
  integrity(refund.state === 'executed' ? intent.providerRef === (refund.providerRef ?? internalAccountRefundRef(refund.id))
    : refund.state === 'failed' || intent.providerRef === null)
  return { purchase, finance, refund, intent }
}
