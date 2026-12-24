import { and, eq, isNull } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import { prepareInvoiceDocument, preparedInvoiceDocument, type PrepareInvoiceDocumentInput } from '@openprim/invoicing/documents'
import { getOrderRefund, type OrderFinanceRefund } from '@openprim/commerce-orders/finance'
import { system } from '@openprim/util/actor'
import { marketplaceInvoiceDocument, type MarketplaceDocumentsSchema } from './schema.js'
import { issuerScope } from './keys.js'
import { loadSource, checkedPlans, components, type PlanRow, type Source } from './source.js'
import { mappingView, type MappingRow } from './rows.js'
import { saleInput, refundInput } from './build.js'
import { integrity, MarketplaceDocumentError, safely, unconfigured } from './errors.js'
import type { MarketplaceDocumentDependencies, MarketplaceDocument, MarketplaceDocumentBatch } from './types.js'
import * as capture from './capture.js'
import * as v from './validate.js'

export async function originalRefund<S extends MarketplaceDocumentsSchema>(tx: PostgresTransaction<S>, source: Source, refundId: string): Promise<OrderFinanceRefund> {
  const refund = await getOrderRefund(tx, system, refundId)
  if (!refund || refund.orderId !== source.purchase.orderId) throw new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_NOT_FOUND')
  if (refund.state !== 'executed') throw new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_CONFLICT')
  integrity(refund.currency === source.purchase.currency && refund.items.every(item => source.finance.items.some(original => original.id === item.itemId)))
  return refund
}
export async function expectedRefundInput<S extends MarketplaceDocumentsSchema>(tx: PostgresTransaction<S>, source: Source, plan: PlanRow,
  refund: OrderFinanceRefund): Promise<PrepareInvoiceDocumentInput | null> {
  const ids = new Set(components(source, plan.vendorId).map(part => part.item.id))
  if (!refund.items.some(item => ids.has(item.itemId))) return null
  const [original] = await tx.select().from(marketplaceInvoiceDocument).where(and(eq(marketplaceInvoiceDocument.planId, plan.id),
    eq(marketplaceInvoiceDocument.kind, 'sale'), isNull(marketplaceInvoiceDocument.refundId))).limit(1)
  if (!original) throw unconfigured('saleDocument', `The invoice of purchase ${source.purchase.id} is not prepared yet, so there is nothing to credit`)
  const issued = await mappingView(tx, original, plan)
  if (issued.document.state !== 'issued') throw unconfigured('saleDocument', `The invoice of purchase ${source.purchase.id} is not issued yet, so there is nothing to credit`)
  return refundInput(source, plan, refund, issued.id)
}
export function sourceDocumentHash(plan: PlanRow, input: PrepareInvoiceDocumentInput): Promise<string> {
  // Documents from earlier have the word quantity in this hash, so it stays in it.
  const lineItems = input.document.lineItems.map(line => ({ description: line.description, quantity: line.qty, unitAmountMinor: line.unitAmountMinor,
    taxTreatment: line.taxTreatment, vatRateBasisPoints: line.vatRateBasisPoints }))
  return v.hash({ planHash: plan.sourceHash, input: { ...input, document: { ...input.document, lineItems } } })
}
async function bindDocument<S extends MarketplaceDocumentsSchema>(tx: PostgresTransaction<S>, plan: PlanRow,
  input: PrepareInvoiceDocumentInput, refundId: string | null): Promise<MarketplaceDocument> {
  const kind = refundId === null ? 'sale' : 'refund', sourceHash = await sourceDocumentHash(plan, input)
  const [prior] = await tx.select().from(marketplaceInvoiceDocument).where(and(eq(marketplaceInvoiceDocument.planId, plan.id),
    eq(marketplaceInvoiceDocument.kind, kind), refundId === null ? isNull(marketplaceInvoiceDocument.refundId) : eq(marketplaceInvoiceDocument.refundId, refundId))).limit(1)
  if (prior) {
    if (prior.sourceDocumentHash !== sourceHash) throw new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_CONFLICT')
    return mappingView(tx, prior, plan)
  }
  const document = await prepareInvoiceDocument(tx, issuerScope(plan, plan.vendorId), input)
  const [prepared] = await tx.select({ requestHash: preparedInvoiceDocument.requestHash }).from(preparedInvoiceDocument)
    .where(and(eq(preparedInvoiceDocument.id, document.id), eq(preparedInvoiceDocument.ownerRef, issuerScope(plan, plan.vendorId).ownerRef))).limit(1)
  integrity(prepared !== undefined && /^[a-f0-9]{64}$/.test(prepared.requestHash))
  const [mapping] = await tx.insert(marketplaceInvoiceDocument).values({ id: document.id, planId: plan.id,
    marketplaceKey: plan.marketplaceKey, purchaseId: plan.purchaseId, orderId: plan.orderId, buyerUserId: plan.buyerUserId,
    vendorId: plan.vendorId, sellerOwnerUserId: plan.sellerOwnerUserId, refundId, kind,
    sourceDocumentHash: sourceHash, preparedRequestHash: prepared.requestHash, createdAt: document.createdAt }).returning()
  integrity(mapping !== undefined && mapping.id === document.id && mapping.sourceDocumentHash === sourceHash)
  return mappingView(tx, mapping, plan)
}
export async function prepareMarketplaceSaleDocuments<S extends MarketplaceDocumentsSchema>(tx: PostgresTransaction<S>, depsValue: MarketplaceDocumentDependencies<S>, purchaseId: string): Promise<MarketplaceDocumentBatch> {
  getTransactionIdentity(tx)
  const deps = capture.dependencies(depsValue), id = v.uuid(purchaseId, 'purchaseId')
  return safely(() => tx.transaction(async scoped => {
    const source = await loadSource(scoped, deps, id)
    if (source.purchase.state !== 'paid') throw new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_NOT_PAID')
    const plans = await checkedPlans(scoped, source, deps.policy.marketplaceKey), items: MarketplaceDocument[] = []
    for (const plan of plans) items.push(await bindDocument(scoped, plan, saleInput(source, plan), null))
    integrity(items.reduce((sum, item) => sum + item.document.totalMinor, 0n) === source.finance.totalMinor)
    return { purchaseId: id, items }
  }))
}
export async function prepareMarketplaceRefundDocuments<S extends MarketplaceDocumentsSchema>(tx: PostgresTransaction<S>, depsValue: MarketplaceDocumentDependencies<S>,
  purchaseId: string, refundId: string): Promise<MarketplaceDocumentBatch> {
  getTransactionIdentity(tx)
  const deps = capture.dependencies(depsValue), id = v.uuid(purchaseId, 'purchaseId'), refundKey = v.uuid(refundId, 'refundId')
  return safely(() => tx.transaction(async scoped => {
    const source = await loadSource(scoped, deps, id)
    if (source.purchase.state !== 'paid') throw new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_NOT_PAID')
    const plans = await checkedPlans(scoped, source, deps.policy.marketplaceKey), refund = await originalRefund(scoped, source, refundKey)
    const items: MarketplaceDocument[] = []
    for (const plan of plans) {
      const input = await expectedRefundInput(scoped, source, plan, refund)
      if (input) items.push(await bindDocument(scoped, plan, input, refundKey))
    }
    integrity(items.reduce((sum, item) => sum + item.document.totalMinor, 0n) === refund.amountMinor)
    return { purchaseId: id, items }
  }))
}
/** Service validation reconstructs original financial evidence; it never accepts a request-authored invoice. */
export async function verifyMappedSource<S extends MarketplaceDocumentsSchema>(tx: PostgresTransaction<S>, deps: MarketplaceDocumentDependencies<S>, id: string): Promise<MappingRow> {
  const [mapping] = await tx.select().from(marketplaceInvoiceDocument).where(and(eq(marketplaceInvoiceDocument.id, id),
    eq(marketplaceInvoiceDocument.marketplaceKey, deps.policy.marketplaceKey))).limit(1)
  if (!mapping) throw new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_NOT_FOUND')
  const source = await loadSource(tx, deps, mapping.purchaseId)
  if (source.purchase.state !== 'paid') throw new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_NOT_PAID')
  const plan = (await checkedPlans(tx, source, deps.policy.marketplaceKey)).find(item => item.id === mapping.planId)
  integrity(plan !== undefined)
  const input = mapping.refundId === null ? saleInput(source, plan)
    : await expectedRefundInput(tx, source, plan, await originalRefund(tx, source, mapping.refundId))
  integrity(input !== null && mapping.sourceDocumentHash === await sourceDocumentHash(plan, input))
  await mappingView(tx, mapping, plan)
  return mapping
}
