import { and, asc, eq } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import type { InvoiceIssuerScope } from '../issuers/types.js'
import { invoiceDocumentRecord, preparedInvoiceDocument, preparedInvoiceLine, preparedInvoicePayment, type InvoiceDocumentsSchema } from './schema.js'
import type { PreparedInvoiceDocument, PrepareInvoiceDocumentInput } from './types.js'
import { integrity, InvoiceDocumentError } from './errors.js'
import { documentKey } from './keys.js'
import * as v from './validate.js'

export type PreparedRow = typeof preparedInvoiceDocument.$inferSelect
export type ProtocolRow = typeof invoiceDocumentRecord.$inferSelect
export async function header<S extends InvoiceDocumentsSchema>(q: Querier<S>, scope: InvoiceIssuerScope, id: string, lock = false): Promise<PreparedRow | null> {
  const query = q.select().from(preparedInvoiceDocument).where(and(eq(preparedInvoiceDocument.id, id), eq(preparedInvoiceDocument.ownerRef, scope.ownerRef))).limit(1)
  const [row] = await (lock ? query.for('update') : query)
  return row ?? null
}
export async function protocol<S extends InvoiceDocumentsSchema>(q: Querier<S>, id: string, lock = false): Promise<ProtocolRow | null> {
  const query = q.select().from(invoiceDocumentRecord).where(eq(invoiceDocumentRecord.idempotencyKey, documentKey(id))).limit(1)
  const [row] = await (lock ? query.for('update') : query)
  return row ?? null
}
/** Reconstruct only validated owned fields and verify the exact immutable source hash. */
export async function originalInput<S extends InvoiceDocumentsSchema>(q: Querier<S>, row: PreparedRow): Promise<PrepareInvoiceDocumentInput> {
  const lines = await q.select().from(preparedInvoiceLine).where(eq(preparedInvoiceLine.preparedId, row.id)).orderBy(asc(preparedInvoiceLine.position))
  const payments = await q.select().from(preparedInvoicePayment).where(eq(preparedInvoicePayment.preparedId, row.id)).orderBy(asc(preparedInvoicePayment.position))
  try {
    integrity(lines.length > 0 && lines.length <= 128 && payments.length <= 128)
    v.uuid(row.id, 'id'); v.text(row.ownerRef, 'ownerRef'); v.date(row.createdAt, 'createdAt')
    for (const [position, line] of lines.entries()) integrity(line.position === position)
    for (const [position, payment] of payments.entries()) integrity(payment.position === position)
    const input = v.input({ issuerId: row.issuerId, sourceType: row.sourceType, sourceId: row.sourceId,
      originalDocumentId: row.originalDocumentId, expectedTotalMinor: row.totalMinor,
      document: { docType: row.documentType, currency: row.currency, lang: row.language,
        customer: { name: row.customerName, ...(row.customerEmail === null ? {} : { email: row.customerEmail }), ...(row.customerTaxId === null ? {} : { taxId: row.customerTaxId }) },
        lineItems: lines.map(line => ({ description: line.description, qty: line.quantity, unitAmountMinor: line.unitAmountMinor,
          taxTreatment: line.taxTreatment, vatRateBasisPoints: line.vatRateBasisPoints })),
        payments: payments.map(payment => ({ method: payment.method, amountMinor: payment.amountMinor, date: payment.date, currency: payment.currency,
          ...(payment.reference === null ? {} : { reference: payment.reference }), ...(payment.bankName === null ? {} : { bankName: payment.bankName }),
          ...(payment.bankBranch === null ? {} : { bankBranch: payment.bankBranch }), ...(payment.bankAccount === null ? {} : { bankAccount: payment.bankAccount }) })),
      } })
    integrity(input.document.lineItems.reduce((sum, line, index) => {
      const tax = v.lineTax(line)
      integrity(tax === lines[index]!.unitTaxMinor)
      return sum + tax * BigInt(line.qty)
    }, 0n) === row.taxMinor)
    integrity(await v.requestHash(row.ownerRef, input) === row.requestHash)
    return input
  } catch { throw new InvoiceDocumentError('INVOICE_DOCUMENT_INTEGRITY') }
}
export async function view<S extends InvoiceDocumentsSchema>(q: Querier<S>, row: PreparedRow): Promise<PreparedInvoiceDocument> {
  await originalInput(q, row)
  const existing = await protocol(q, row.id)
  let state: PreparedInvoiceDocument['state'] = 'prepared', result: PreparedInvoiceDocument['result'] = null
  if (existing) {
    if (existing.documentId !== '') {
      try { result = v.result({ documentId: existing.documentId, documentNumber: existing.documentNumber, documentUrl: existing.documentUrl }) }
      catch { throw new InvoiceDocumentError('INVOICE_DOCUMENT_INTEGRITY') }
      state = 'issued'
    } else {
      integrity(existing.documentNumber === '' && existing.documentUrl === '')
      state = existing.providerCalledAt === null ? 'issuing' : 'reconciliation_required'
    }
  }
  return { id: row.id, issuerId: row.issuerId, ownerRef: row.ownerRef, sourceType: row.sourceType, sourceId: row.sourceId,
    documentType: row.documentType, currency: row.currency, language: row.language, totalMinor: row.totalMinor,
    originalDocumentId: row.originalDocumentId, createdAt: new Date(row.createdAt), state, result }
}
