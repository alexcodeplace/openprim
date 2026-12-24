import { and, asc, eq, sql } from 'drizzle-orm'
import type { PostgresTransaction, Querier } from '@openprim/db'
import { order, getOrderById } from '@openprim/commerce-orders'
import { getOrderFinance, orderFinance, type OrderFinance, type OrderAccountFunding } from '@openprim/commerce-orders/finance'
import { system } from '@openprim/util/actor'
import { copyProgramRewardPolicy } from '../conversions.js'
import { purchaseSession, purchaseLine, purchaseDelivery, purchaseProgram, purchaseProgramBudget, type PurchaseDbSchema } from './schema.js'
import type { CheckoutCustomerFacts, PurchaseComposition, PurchaseView } from './types.js'
import { PurchaseError, integrity } from './errors.js'
import { customer, market } from './config.js'
import * as v from './validate.js'

export type SessionRow = typeof purchaseSession.$inferSelect
export type LineRow = typeof purchaseLine.$inferSelect
export type DeliveryRow = typeof purchaseDelivery.$inferSelect
export type ProgramRow = typeof purchaseProgram.$inferSelect
export type BudgetRow = typeof purchaseProgramBudget.$inferSelect
export type FundingRow = typeof orderFinance.$inferSelect
export interface PurchaseSnapshot {
  row: SessionRow
  lines: LineRow[]
  deliveries: DeliveryRow[]
  programs: ProgramRow[]
  budgets: BudgetRow[]
  finance: OrderFinance
  funding: FundingRow
}
export async function clock<S extends PurchaseDbSchema>(q: Querier<S>): Promise<Date> {
  const raw: unknown = await q.execute(sql`SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::text AS now`)
  const rows: unknown = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? (raw as { rows?: unknown }).rows : undefined
  integrity(Array.isArray(rows) && rows.length === 1)
  const value = rows[0] as { now?: unknown }
  integrity(typeof value?.now === 'string' && /^-?\d{1,16}$/.test(value.now))
  const now = new Date(Number(value.now))
  integrity(Number.isFinite(now.getTime()))
  return now
}
export async function lockCustomer<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, deps: PurchaseComposition<S>, buyer: string): Promise<CheckoutCustomerFacts> {
  const found = await deps.customers.lockCustomer(tx, buyer)
  if (!found) throw new PurchaseError('PURCHASE_NOT_FOUND')
  return customer(found, buyer)
}
/** The initial lookup is identity-only; every mutation then locks customer before source and order. */
export async function lockSession<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, deps: PurchaseComposition<S>, id: string,
  expectedBuyer?: string): Promise<{ row: SessionRow; customer: CheckoutCustomerFacts }> {
  const predicate = and(eq(purchaseSession.id, id), expectedBuyer === undefined ? undefined : eq(purchaseSession.buyerUserId, expectedBuyer))
  const [identity] = await tx.select({ buyer: purchaseSession.buyerUserId }).from(purchaseSession).where(predicate).limit(1)
  if (!identity) throw new PurchaseError('PURCHASE_NOT_FOUND')
  const buyer = await lockCustomer(tx, deps, identity.buyer)
  const [row] = await tx.select().from(purchaseSession).where(and(eq(purchaseSession.id, id), eq(purchaseSession.buyerUserId, buyer.userId))).for('update')
  if (!row) throw new PurchaseError('PURCHASE_NOT_FOUND')
  if (row.orderId !== null) {
    const [root] = await tx.select({ id: order.id, buyer: order.buyerUserId }).from(order).where(eq(order.id, row.orderId)).for('update')
    integrity(root !== undefined && root.buyer === buyer.userId)
  }
  return { row, customer: buyer }
}
export async function lineRows<S extends PurchaseDbSchema>(q: Querier<S>, id: string): Promise<LineRow[]> {
  const lines = await q.select().from(purchaseLine).where(eq(purchaseLine.purchaseId, id)).orderBy(asc(purchaseLine.position))
  integrity(lines.length > 0 && lines.length <= 64)
  for (const [position, line] of lines.entries()) {
    integrity(line.position === position)
    v.uuid(line.variantId, 'variantId'); v.uuid(line.productId, 'productId'); v.uuid(line.vendorId, 'vendorId'); v.uuid(line.vendorOwnerUserId, 'ownerUserId')
    if (line.settlementPolicyRef !== null) v.uuid(line.settlementPolicyRef, 'settlementPolicyRef')
    v.integer(line.quantity, 'quantity', 2147483647); v.money(line.unitAmountMinor, 'unitAmountMinor')
    v.choice(line.priceMode, ['inclusive', 'exclusive'], 'priceMode'); v.integer(line.feeBasisPoints, 'feeBasisPoints', 10000, 0)
    v.text(line.title, 'title', 500); v.text(line.sku, 'sku', 200)
    for (const category of v.array(line.categoryIds, 'categoryIds', 256)) v.uuid(category, 'categoryId')
    for (const tag of v.array(line.tags, 'tags', 256)) v.text(tag, 'tag', 200)
  }
  return lines
}
export async function snapshot<S extends PurchaseDbSchema>(q: Querier<S>, row: SessionRow, verify = true): Promise<PurchaseSnapshot> {
  integrity(row.orderId !== null)
  const lines = await lineRows(q, row.id)
  const deliveries = await q.select().from(purchaseDelivery).where(eq(purchaseDelivery.purchaseId, row.id)).orderBy(asc(purchaseDelivery.position))
  const programs = await q.select().from(purchaseProgram).where(eq(purchaseProgram.purchaseId, row.id)).orderBy(asc(purchaseProgram.position))
  const budgets = await q.select().from(purchaseProgramBudget).where(eq(purchaseProgramBudget.purchaseId, row.id))
    .orderBy(asc(purchaseProgramBudget.programKey), asc(purchaseProgramBudget.variantId))
  const finance = await getOrderFinance(q, system, row.orderId)
  const [funding] = await q.select().from(orderFinance).where(eq(orderFinance.orderId, row.orderId))
  integrity(finance !== null && funding !== undefined && finance.currency === row.currency)
  const configured = market(row.marketConfig)
  integrity(configured.key === row.market && configured.version === row.marketVersion && configured.currency === row.currency
    && configured.priceMode === row.priceMode && configured.provider === row.provider
    && (finance.provider === null || finance.provider === row.provider))
  const [root] = await q.select().from(order).where(eq(order.id, row.orderId))
  integrity(root !== undefined && root.financeManaged && root.buyerUserId === row.buyerUserId
    && root.currency === row.currency && root.total === finance.totalMinor)
  if (row.state === 'paid') integrity(finance.status === 'paid' && finance.paidAt?.getTime() === row.paidAt?.getTime()
    && finance.providerRef === row.providerRef && root.chargeRef !== null && root.chargeRef.length > 0
    && (finance.providerRef === null || finance.providerRef === root.chargeRef))

  integrity(deliveries.length > 0 && deliveries.length <= 64 && deliveries.length === new Set(lines.map(line => line.vendorId)).size)
  integrity(programs.length <= 32 && programs.every((item, position) => item.position === position))
  for (const [position, delivery] of deliveries.entries()) {
    integrity(delivery.position === position && lines.some(line => line.vendorId === delivery.vendorId))
    v.address(delivery.address); v.address(delivery.origin)
    v.money(delivery.selectedAmountMinor, 'shipping'); v.money(delivery.serviceAmountMinor, 'serviceAmountMinor')
    v.money(delivery.qualifyingSubtotalMinor, 'qualifyingSubtotalMinor')
    if (delivery.freeThresholdMinor !== null) v.money(delivery.freeThresholdMinor, 'freeThresholdMinor')
  }
  const financeById = new Map(finance.items.map(item => [item.id, item]))
  for (const line of lines) {
    const item = financeById.get(line.variantId)
    integrity(line.orderLineId !== null && line.stockReservationId !== null && item !== undefined
      && item.orderLineId === line.orderLineId && item.vendorId === line.vendorId)
  }
  integrity(budgets.length === programs.length * lines.length)
  for (const line of lines) {
    const allocated = budgets.filter(item => item.variantId === line.variantId)
    integrity(allocated.length === programs.length && allocated.every(item => programs.some(program => program.programKey === item.programKey)))
    integrity(allocated.reduce((sum, item) => sum + v.money(item.amountMinor, 'programBudget'), 0n) === financeById.get(line.variantId)!.rewardBudgetMinor)
  }
  const result = { row, lines, deliveries, programs, budgets, finance, funding }
  if (verify) integrity(row.promiseHash !== null && row.promiseHash === await promiseHash(result))
  return result
}
/** Explicit field order normalizes JSONB objects while excluding mutable outcome and shipment fields. */
export function promiseHash(source: PurchaseSnapshot): Promise<string> {
  const { row, lines, deliveries, programs, budgets, finance, funding } = source
  return v.hash({ id: row.id, buyerUserId: row.buyerUserId, orderId: row.orderId, operationId: row.operationId, requestHash: row.requestHash,
    market: market(row.marketConfig), currency: row.currency, priceMode: row.priceMode, provider: row.provider,
    expiresAt: row.expiresAt, createdAt: row.createdAt, promotionReservationId: row.promotionReservationId,
    lines: lines.map(line => ({ variantId: line.variantId, productId: line.productId, vendorId: line.vendorId, vendorOwnerUserId: line.vendorOwnerUserId,
      title: line.title, sku: line.sku, quantity: line.quantity, unitAmountMinor: line.unitAmountMinor, priceMode: line.priceMode,
      feeBasisPoints: line.feeBasisPoints, categoryIds: line.categoryIds, tags: line.tags, orderLineId: line.orderLineId, stockReservationId: line.stockReservationId,
      ...(line.settlementPolicyRef === null ? {} : { settlementPolicyRef: line.settlementPolicyRef }) })),
    deliveries: deliveries.map(item => ({ vendorId: item.vendorId, serviceId: item.serviceId, method: item.method,
      address: v.address(item.address), origin: v.address(item.origin), serviceAmountMinor: item.serviceAmountMinor,
      freeThresholdMinor: item.freeThresholdMinor, selectedAmountMinor: item.selectedAmountMinor, qualifyingSubtotalMinor: item.qualifyingSubtotalMinor,
      priceMode: item.priceMode, countries: item.countries, feeBasisPoints: item.feeBasisPoints, pickupLocationId: item.pickupLocationId })),
    programs: programs.map(item => ({ programKey: item.programKey, source: item.source, policy: copyProgramRewardPolicy(item.policy),
      budgetBasisPoints: item.budgetBasisPoints, conversionId: item.conversionId })),
    budgets: budgets.map(item => ({ programKey: item.programKey, variantId: item.variantId, amountMinor: item.amountMinor })),
    finance: { requestHash: funding.requestHash, chargeKey: finance.chargeKey, currency: finance.currency,
      provider: finance.provider, externalMinor: finance.externalMinor, creditMinor: finance.creditMinor, totalMinor: finance.totalMinor,
      creditAccountId: funding.creditAccountId, creditOwnerRef: funding.creditOwnerRef, creditReservationId: funding.creditReservationId,
      items: finance.items.map(item => ({ id: item.id, orderLineId: item.orderLineId, vendorId: item.vendorId,
        originalNetMinor: item.originalNetMinor, discountNetMinor: item.discountNetMinor, taxMinor: item.taxMinor,
        platformTaxMinor: item.platformTaxMinor, vendorShareMinor: item.vendorShareMinor, rewardBudgetMinor: item.rewardBudgetMinor,
        totalMinor: item.totalMinor, externalMinor: item.externalMinor, creditMinor: item.creditMinor,
        rate: { basisPoints: item.rate.basisPoints, jurisdiction: item.rate.jurisdiction, ruleRef: item.rate.ruleRef } })) } })
}
export function creditFunding(source: PurchaseSnapshot): OrderAccountFunding | null {
  const row = source.funding
  if (row.creditMinor === 0n) return null
  integrity(row.creditAccountId !== null && row.creditOwnerRef === source.row.buyerUserId && row.creditReservationId !== null)
  return { accountId: row.creditAccountId, ownerRef: row.creditOwnerRef, reservationId: row.creditReservationId, amountMinor: row.creditMinor }
}
/**
 * A buyer does not see how the money is shared out. The browser package needs splits that add up to the total, also in versions
 * that apps have already, so a purchase has a single one that says no more than the total.
 */
const wholeTotal = (order: { id: string; total: bigint }) =>
  ({ id: order.id, orderId: order.id, vendorId: null, amount: order.total, funder: 'platform' as const })
export async function view<S extends PurchaseDbSchema>(q: Querier<S>, row: SessionRow): Promise<PurchaseView> {
  integrity(row.state !== 'preparing' && row.orderId !== null)
  const source = await snapshot(q, row)
  const root = await getOrderById(q, { userId: row.buyerUserId, capabilities: [] }, row.orderId)
  integrity(root !== null && root.currency === row.currency && root.total === source.finance.totalMinor)
  integrity(root.lines.length === source.lines.length && source.lines.every(line => root.lines.some(item =>
    item.id === line.orderLineId && item.variantId === line.variantId && item.vendorId === line.vendorId && item.qty === line.quantity)))
  if (row.state === 'ready') integrity(root.status === 'pending')
  if (row.state === 'committed' || row.state === 'unknown') integrity(root.status === 'charging')
  if (row.state === 'cancelled') integrity(root.status === 'failed')
  if (row.state === 'paid') integrity(source.deliveries.every(item => item.shipmentId !== null))

  integrity(row.state === 'paid' ? source.finance.status === 'paid' && row.paidAt?.getTime() === source.finance.paidAt?.getTime()
    && row.providerRef === source.finance.providerRef : source.finance.status === 'unpaid')
  return { id: row.id, orderId: row.orderId, market: row.market, marketVersion: row.marketVersion, buyerUserId: row.buyerUserId,
    state: row.state, currency: row.currency, totalMinor: source.finance.totalMinor, externalMinor: source.finance.externalMinor,
    creditMinor: source.finance.creditMinor, expiresAt: new Date(row.expiresAt), createdAt: new Date(row.createdAt), paidAt: row.paidAt === null ? null : new Date(row.paidAt),
    providerRef: row.providerRef, order: { ...root, splits: [wholeTotal(root)] },
    lines: source.lines.map(line => ({ variantId: line.variantId, productId: line.productId, vendorId: line.vendorId,
      title: line.title, sku: line.sku, quantity: line.quantity, unitAmountMinor: line.unitAmountMinor, priceMode: line.priceMode, orderLineId: line.orderLineId! })),
    shipments: source.deliveries.flatMap(item => item.shipmentId === null ? [] : [{ vendorId: item.vendorId, shipmentId: item.shipmentId, serviceId: item.serviceId, method: item.method }]) }
}
export async function updateSession<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, row: SessionRow, patch: Partial<Pick<SessionRow,
  'state' | 'providerRef' | 'paidAt' | 'committedAt' | 'cancellationSource' | 'cancellationCode'>>): Promise<SessionRow> {
  const [updated] = await tx.update(purchaseSession).set({ ...patch, updatedAt: await clock(tx) }).where(and(eq(purchaseSession.id, row.id),
    eq(purchaseSession.buyerUserId, row.buyerUserId), eq(purchaseSession.state, row.state))).returning()
  integrity(updated !== undefined && updated.state === (patch.state ?? row.state) && updated.promiseHash === row.promiseHash && updated.orderId === row.orderId)
  return updated
}
