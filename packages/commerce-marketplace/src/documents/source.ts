import { asc, eq } from 'drizzle-orm'
import type { PostgresTransaction } from '@openprim/db'
import { getPurchase, readPurchaseSettlementSource, purchaseDelivery,
  type PurchaseView, type PurchaseVendorFacts } from '../purchase.js'
import { getOrderFinance, type OrderFinance, type OrderFinanceItem } from '@openprim/commerce-orders/finance'
import type { CustomerParty } from '@openprim/invoicing'
import { system } from '@openprim/util/actor'
import { purchaseInvoicePlan, type MarketplaceDocumentsSchema } from './schema.js'
import type { MarketplaceDocumentDependencies, MarketplaceDocumentRule } from './types.js'
import { checkedIssuer } from './issuers.js'
import { integrity, MarketplaceDocumentError, stored, unconfigured } from './errors.js'
import * as v from './validate.js'

export type PlanRow = typeof purchaseInvoicePlan.$inferSelect
export interface Source { purchase: PurchaseView; finance: OrderFinance; vendors: PurchaseVendorFacts[]; descriptions: Map<string, string> }
export interface PlanComponent { item: OrderFinanceItem; description: string }
export function planParty(row: PlanRow): CustomerParty {
  return stored(() => v.party({ name: row.customerName, ...(row.customerEmail === null ? {} : { email: row.customerEmail }),
    ...(row.customerTaxId === null ? {} : { taxId: row.customerTaxId }) }))
}
export function planRule(row: PlanRow): MarketplaceDocumentRule {
  return stored(() => v.rule({ currency: row.currency, language: row.language, mode: row.ruleMode,
    documentType: row.documentType, platformIssuerId: row.ruleMode === 'platform' ? row.issuerId : null,
    externalPaymentMethod: row.externalPaymentMethod }))
}
export async function loadSource<S extends MarketplaceDocumentsSchema>(tx: PostgresTransaction<S>, deps: MarketplaceDocumentDependencies<S>, purchaseId: string): Promise<Source> {
  const facts = await readPurchaseSettlementSource(tx, deps.purchase, purchaseId)
  const purchase = await getPurchase(tx, system, facts.purchaseId)
  const finance = await getOrderFinance(tx, system, facts.orderId)
  integrity(purchase !== null && finance !== null && purchase.id === facts.purchaseId && purchase.orderId === facts.orderId
    && purchase.buyerUserId === facts.buyerUserId && purchase.state === facts.state && purchase.currency === facts.currency
    && finance.currency === purchase.currency && finance.totalMinor === purchase.totalMinor
    && ((purchase.state === 'paid') === (finance.status === 'paid')))
  if (finance.status === 'paid') integrity(finance.paidAt !== null && finance.paidAt.getTime() === facts.paidAt?.getTime()
    && finance.paidAt.getTime() === purchase.paidAt?.getTime() && typeof facts.paymentRef === 'string'
    && (finance.externalMinor === 0n || finance.providerRef === facts.paymentRef))
  const delivery = await tx.select({ vendorId: purchaseDelivery.vendorId, serviceId: purchaseDelivery.serviceId })
    .from(purchaseDelivery).where(eq(purchaseDelivery.purchaseId, purchaseId))
  const descriptions = new Map<string, string>()
  for (const item of finance.items) {
    if (item.orderLineId !== null) {
      const original = purchase.lines.find(line => line.orderLineId === item.orderLineId)
      integrity(original !== undefined && original.vendorId === item.vendorId)
      descriptions.set(item.id, original.title)
    } else {
      const original = delivery.find(line => line.vendorId === item.vendorId)
      integrity(original !== undefined)
      descriptions.set(item.id, `Shipping: ${original.serviceId}`)
    }
  }
  integrity(descriptions.size === finance.items.length && facts.vendors.length > 0 && facts.vendors.length <= 64)
  return { purchase, finance, vendors: facts.vendors, descriptions }
}
export function components(source: Source, vendorId: string | null): PlanComponent[] {
  const items = source.finance.items.filter(item => vendorId === null || item.vendorId === vendorId)
  integrity(items.length > 0 && items.length <= 128)
  return items.map(item => {
    const description = source.descriptions.get(item.id)
    integrity(description !== undefined)
    return { item, description }
  })
}
export function planHash(source: Source, row: PlanRow): Promise<string> {
  return v.hash({ id: row.id, marketplaceKey: row.marketplaceKey, policyVersion: row.policyVersion,
    purchaseId: source.purchase.id, orderId: source.purchase.orderId, buyerUserId: source.purchase.buyerUserId,
    vendorId: row.vendorId, sellerOwnerUserId: row.sellerOwnerUserId, issuerId: row.issuerId,
    rule: planRule(row), party: planParty(row), totalMinor: row.totalMinor, taxMinor: row.taxMinor, createdAt: row.createdAt,
    components: components(source, row.vendorId).map(({ item, description }) => ({ id: item.id, orderLineId: item.orderLineId,
      vendorId: item.vendorId, originalNetMinor: item.originalNetMinor, discountNetMinor: item.discountNetMinor,
      taxMinor: item.taxMinor, platformTaxMinor: item.platformTaxMinor, vendorShareMinor: item.vendorShareMinor,
      rewardBudgetMinor: item.rewardBudgetMinor, rate: item.rate, totalMinor: item.totalMinor,
      externalMinor: item.externalMinor, creditMinor: item.creditMinor, description })) })
}
export async function checkedPlans<S extends MarketplaceDocumentsSchema>(tx: PostgresTransaction<S>, source: Source, marketplaceKey: string): Promise<PlanRow[]> {
  const rows = await tx.select().from(purchaseInvoicePlan).where(eq(purchaseInvoicePlan.purchaseId, source.purchase.id))
    .orderBy(asc(purchaseInvoicePlan.scopeKey)).limit(65)
  if (!rows.length) throw unconfigured('purchase', `Purchase ${source.purchase.id} was made without invoices`)
  integrity(rows.length <= 64)
  if (rows.some(row => row.marketplaceKey !== marketplaceKey)) throw new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_NOT_FOUND')
  const first = rows[0]!
  integrity(rows.every(row => row.ruleMode === first.ruleMode && row.policyVersion === first.policyVersion
    && row.language === first.language && row.documentType === first.documentType && row.externalPaymentMethod === first.externalPaymentMethod
    && row.customerName === first.customerName && row.customerEmail === first.customerEmail && row.customerTaxId === first.customerTaxId))
  if (first.ruleMode === 'platform') integrity(rows.length === 1 && first.vendorId === null && first.scopeKey === 'platform' && first.sellerOwnerUserId === null)
  else integrity(rows.length === source.vendors.length && source.vendors.every(seller => rows.some(row => row.vendorId === seller.vendorId && row.sellerOwnerUserId === seller.ownerUserId && row.scopeKey === seller.vendorId)))
  for (const row of rows) {
    stored(() => { v.uuid(row.id, 'planId'); v.uuid(row.issuerId, 'issuerId'); v.date(row.createdAt, 'createdAt'); v.id(row.policyVersion, 'policyVersion') })
    integrity(row.orderId === source.purchase.orderId && row.buyerUserId === source.purchase.buyerUserId && row.currency === source.purchase.currency)
    const parts = components(source, row.vendorId)
    integrity(parts.reduce((sum, part) => sum + part.item.totalMinor, 0n) === row.totalMinor
      && parts.reduce((sum, part) => sum + part.item.taxMinor, 0n) === row.taxMinor
      && row.sourceHash === await planHash(source, row))
    await checkedIssuer(tx, { marketplaceKey }, row.vendorId, row.issuerId, row.currency, row.language, false, false)
  }
  integrity(rows.reduce((sum, row) => sum + row.totalMinor, 0n) === source.finance.totalMinor
    && rows.reduce((sum, row) => sum + row.taxMinor, 0n) === source.purchase.order.tax)
  return rows
}
