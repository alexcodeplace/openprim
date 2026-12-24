import { and, eq, sql } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import type { InvoiceIssuerScope } from '../issuers/types.js'
import { scope as copyScope } from '../issuers/validate.js'
import { byId as issuerById, databaseNow, view as issuerView } from '../issuers/rows.js'
import { preparedInvoiceDocument, preparedInvoiceLine, preparedInvoicePayment, type InvoiceDocumentsSchema } from './schema.js'
import { header, originalInput, protocol, view } from './rows.js'
import { integrity, InvoiceDocumentError, safely } from './errors.js'
import type { PreparedInvoiceDocument, PrepareInvoiceDocumentInput } from './types.js'
import * as v from './validate.js'

export async function prepareInvoiceDocument<S extends InvoiceDocumentsSchema>(tx: PostgresTransaction<S>, scopeValue: InvoiceIssuerScope,
  inputValue: PrepareInvoiceDocumentInput): Promise<PreparedInvoiceDocument> {
  getTransactionIdentity(tx)
  const scope = copyScope(scopeValue), input = v.input(inputValue)
  const requestHash = await v.requestHash(scope.ownerRef, input)
  const source = and(eq(preparedInvoiceDocument.ownerRef, scope.ownerRef), eq(preparedInvoiceDocument.sourceType, input.sourceType),
    eq(preparedInvoiceDocument.sourceId, input.sourceId), eq(preparedInvoiceDocument.documentType, input.document.docType))
  return safely(() => tx.transaction(async scoped => {
    const [existing] = await scoped.select().from(preparedInvoiceDocument).where(source).limit(1)
    if (existing) {
      await originalInput(scoped, existing)
      if (existing.requestHash !== requestHash) throw new InvoiceDocumentError('INVOICE_DOCUMENT_CONFLICT')
      return view(scoped, existing)
    }
    const issuer = await issuerById(scoped, scope, input.issuerId, true)
    if (!issuer) throw new InvoiceDocumentError('INVOICE_DOCUMENT_NOT_FOUND')
    // Recheck after the issuer lock: another request may have completed while this one waited.
    const [winner] = await scoped.select().from(preparedInvoiceDocument).where(source).limit(1)
    if (winner) {
      await originalInput(scoped, winner)
      if (winner.requestHash !== requestHash) throw new InvoiceDocumentError('INVOICE_DOCUMENT_CONFLICT')
      return view(scoped, winner)
    }
    const checked = issuerView(issuer)
    if (!checked.active) throw new InvoiceDocumentError('INVOICE_DOCUMENT_INVALID_STATE')
    if (!checked.currencies.includes(input.document.currency) || !checked.languages.includes(input.document.lang)) throw new InvoiceDocumentError('INVOICE_DOCUMENT_INVALID_INPUT', 'issuerCapabilities')
    if (input.originalDocumentId !== null) {
      const original = await header(scoped, scope, input.originalDocumentId, true)
      if (!original) throw new InvoiceDocumentError('INVOICE_DOCUMENT_NOT_FOUND')
      if (original.issuerId !== input.issuerId || original.currency !== input.document.currency
        || !['invoice', 'invoice_receipt'].includes(original.documentType)) throw new InvoiceDocumentError('INVOICE_DOCUMENT_CONFLICT')
      if ((await view(scoped, original)).state !== 'issued') throw new InvoiceDocumentError('INVOICE_DOCUMENT_INVALID_STATE')
      const [usage] = await scoped.select({ total: sql<string>`COALESCE(SUM(${preparedInvoiceDocument.totalMinor}), 0)::text` }).from(preparedInvoiceDocument)
        .where(eq(preparedInvoiceDocument.originalDocumentId, original.id))
      integrity(usage !== undefined && typeof usage.total === 'string' && /^[0-9]+$/.test(usage.total))
      if (BigInt(usage.total) + input.expectedTotalMinor > original.totalMinor) throw new InvoiceDocumentError('INVOICE_DOCUMENT_EXCEEDS_ORIGINAL')
    }
    const id = crypto.randomUUID()
    integrity(await protocol(scoped, id) === null)
    const [created] = await scoped.insert(preparedInvoiceDocument).values({ id, issuerId: input.issuerId, ownerRef: scope.ownerRef,
      sourceType: input.sourceType, sourceId: input.sourceId, documentType: input.document.docType,
      currency: input.document.currency, language: input.document.lang, totalMinor: input.expectedTotalMinor,
      taxMinor: input.document.lineItems.reduce((sum, line) => sum + v.lineTax(line) * BigInt(line.qty), 0n),
      originalDocumentId: input.originalDocumentId, requestHash, customerName: input.document.customer.name,
      customerEmail: input.document.customer.email ?? null, customerTaxId: input.document.customer.taxId ?? null,
      createdAt: await databaseNow(scoped),
    }).onConflictDoNothing({ target: [preparedInvoiceDocument.ownerRef, preparedInvoiceDocument.sourceType, preparedInvoiceDocument.sourceId, preparedInvoiceDocument.documentType] }).returning()
    if (!created) throw new InvoiceDocumentError('INVOICE_DOCUMENT_CONFLICT')
    await scoped.insert(preparedInvoiceLine).values(input.document.lineItems.map((line, position) => ({ preparedId: id, position, description: line.description, quantity: line.qty,
      unitAmountMinor: line.unitAmountMinor, taxTreatment: line.taxTreatment, vatRateBasisPoints: line.vatRateBasisPoints, unitTaxMinor: v.lineTax(line) })))
    if (input.document.payments?.length) await scoped.insert(preparedInvoicePayment).values(input.document.payments.map((payment, position) => ({ preparedId: id, position,
      method: payment.method, amountMinor: payment.amountMinor, date: payment.date, currency: payment.currency,
      reference: payment.reference ?? null, bankName: payment.bankName ?? null, bankBranch: payment.bankBranch ?? null, bankAccount: payment.bankAccount ?? null })))
    return view(scoped, created)
  }))
}
