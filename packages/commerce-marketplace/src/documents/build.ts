import type { DocumentLineItem, DocumentPayment } from '@openprim/invoicing'
import type { PrepareInvoiceDocumentInput } from '@openprim/invoicing/documents'
import type { OrderFinanceRefund } from '@openprim/commerce-orders/finance'
import { extractVat, fromBasisPoints } from '@openprim/tax/rates-table'
import { accountPaymentReference, refundSourceId } from './keys.js'
import { components, planParty, type PlanRow, type Source } from './source.js'
import { integrity, MarketplaceDocumentError } from './errors.js'

interface LineFacts { description: string; gross: bigint; tax: bigint; basisPoints: number }
function represented(value: LineFacts): DocumentLineItem {
  if (value.gross < 0n || value.gross > BigInt(Number.MAX_SAFE_INTEGER) || value.tax < 0n || value.tax > value.gross
    || extractVat(value.gross, fromBasisPoints(value.basisPoints)).vat !== value.tax) {
    throw new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_UNREPRESENTABLE')
  }
  return { description: value.description, qty: 1, unitAmountMinor: value.gross,
    taxTreatment: value.basisPoints === 0 ? 'zero_rated' : 'inclusive', vatRateBasisPoints: value.basisPoints }
}
export function saleLines(source: Source, plan: PlanRow): DocumentLineItem[] {
  if (plan.totalMinor > BigInt(Number.MAX_SAFE_INTEGER)) throw new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_UNREPRESENTABLE')
  const result = components(source, plan.vendorId).map(({ item, description }) => represented({ description,
    gross: item.totalMinor, tax: item.taxMinor, basisPoints: item.rate.basisPoints }))
  if (plan.totalMinor === 0n && plan.documentType !== 'invoice') throw new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_UNREPRESENTABLE')
  return result
}
export function saleInput(source: Source, plan: PlanRow): PrepareInvoiceDocumentInput {
  integrity(source.finance.status === 'paid' && source.finance.paidAt instanceof Date)
  const parts = components(source, plan.vendorId)
  const payments: DocumentPayment[] = []
  if (plan.documentType === 'invoice_receipt') {
    const external = parts.reduce((sum, part) => sum + part.item.externalMinor, 0n)
    const credit = parts.reduce((sum, part) => sum + part.item.creditMinor, 0n)
    const date = source.finance.paidAt.toISOString().slice(0, 10)
    if (external > 0n) {
      integrity(source.finance.providerRef !== null)
      payments.push({ method: plan.externalPaymentMethod, amountMinor: external, date, currency: plan.currency, reference: source.finance.providerRef })
    }
    if (credit > 0n) payments.push({ method: 'other', amountMinor: credit, date, currency: plan.currency, reference: accountPaymentReference(plan.orderId) })
    integrity(external + credit === plan.totalMinor)
  }
  return { issuerId: plan.issuerId, sourceType: 'marketplace_sale', sourceId: plan.id, originalDocumentId: null,
    expectedTotalMinor: plan.totalMinor, document: { customer: planParty(plan), lineItems: saleLines(source, plan),
      currency: plan.currency, docType: plan.documentType, lang: plan.language, ...(payments.length ? { payments } : {}) } }
}
export function refundInput(source: Source, plan: PlanRow, refund: OrderFinanceRefund, originalDocumentId: string): PrepareInvoiceDocumentInput | null {
  const parts = new Map(components(source, plan.vendorId).map(part => [part.item.id, part]))
  const selected = refund.items.filter(item => parts.has(item.itemId))
  if (!selected.length) return null
  const total = selected.reduce((sum, item) => sum + item.amountMinor, 0n)
  const lineItems = selected.map(item => {
    const original = parts.get(item.itemId)!
    integrity(item.amountMinor <= original.item.totalMinor && item.taxMinor <= original.item.taxMinor)
    return represented({ description: `Refund: ${original.description}`, gross: item.amountMinor, tax: item.taxMinor, basisPoints: original.item.rate.basisPoints })
  })
  return { issuerId: plan.issuerId, sourceType: 'marketplace_refund', sourceId: refundSourceId(refund.id, plan.id),
    originalDocumentId, expectedTotalMinor: total,
    document: { customer: planParty(plan), lineItems, currency: plan.currency, docType: 'credit_note', lang: plan.language } }
}
