import { and, eq, isNotNull } from 'drizzle-orm'
import type { TransactionalDatabase } from '@openprim/db'
import type { InvoiceIssuerScope } from '../issuers/types.js'
import { scope as copyScope } from '../issuers/validate.js'
import { byId as issuerById } from '../issuers/rows.js'
import { invoiceDocumentRecord, type InvoiceDocumentsSchema } from './schema.js'
import { InvoiceDocumentError, integrity, safely } from './errors.js'
import { captureRuntime, credentialsForDocument } from './runtime.js'
import { header, protocol, view } from './rows.js'
import { documentKey } from './keys.js'
import type { InvoiceDocumentRuntime, PreparedInvoiceDocument } from './types.js'
import * as v from './validate.js'

/** Reconciliation can record a verified original receipt, never create or release a document. */
export async function reconcilePreparedInvoiceDocument<S extends InvoiceDocumentsSchema>(db: TransactionalDatabase<S>, scopeValue: InvoiceIssuerScope,
  runtimeValue: InvoiceDocumentRuntime, idValue: string): Promise<PreparedInvoiceDocument> {
  const scope = copyScope(scopeValue), runtime = captureRuntime(runtimeValue), id = v.uuid(idValue, 'id')
  return safely(async () => {
    const row = await header(db, scope, id)
    if (!row) throw new InvoiceDocumentError('INVOICE_DOCUMENT_NOT_FOUND')
    const issuer = await issuerById(db, scope, row.issuerId)
    if (!issuer) throw new InvoiceDocumentError('INVOICE_DOCUMENT_NOT_FOUND')
    if (issuer.provider !== runtime.provider.name) throw new InvoiceDocumentError('INVOICE_DOCUMENT_CONFLICT')
    const original = await view(db, row)
    if (original.state !== 'reconciliation_required') return original
    const reader = runtime.provider.reader
    if (!reader) throw new InvoiceDocumentError('INVOICE_DOCUMENT_RECONCILIATION_UNAVAILABLE')
    const credentials = await credentialsForDocument(db, scope, runtime, row, false)
    const key = documentKey(id)
    const requestedAt = (await protocol(db, id))?.providerCalledAt
    let found: unknown
    try { found = await reader.read({ ...credentials }, { idempotencyKey: key, documentType: row.documentType, currency: row.currency, totalMinor: row.totalMinor,
      ...(requestedAt ? { requestedAt } : {}) }) }
    catch { throw new InvoiceDocumentError('INVOICE_DOCUMENT_INTEGRITY') }
    v.object(found, 'providerResult')
    if (found.status === 'unknown') return original
    if (found.status !== 'found' || found.idempotencyKey !== key || found.documentType !== row.documentType
      || found.currency !== row.currency || found.totalMinor !== row.totalMinor) throw new InvoiceDocumentError('INVOICE_DOCUMENT_CONFLICT')
    const receipt = v.result(found.result)
    return db.transaction(async tx => {
      const claimed = await protocol(tx, id, true)
      integrity(claimed !== null && claimed.providerCalledAt !== null)
      if (claimed.documentId !== '') {
        if (claimed.documentId !== receipt.documentId || claimed.documentNumber !== receipt.documentNumber || claimed.documentUrl !== receipt.documentUrl) throw new InvoiceDocumentError('INVOICE_DOCUMENT_CONFLICT')
        return view(tx, row)
      }
      const [recorded] = await tx.update(invoiceDocumentRecord).set({ documentId: receipt.documentId, documentNumber: receipt.documentNumber, documentUrl: receipt.documentUrl })
        .where(and(eq(invoiceDocumentRecord.idempotencyKey, key), eq(invoiceDocumentRecord.documentId, ''), isNotNull(invoiceDocumentRecord.providerCalledAt))).returning()
      integrity(recorded !== undefined && recorded.documentId === receipt.documentId && recorded.documentNumber === receipt.documentNumber && recorded.documentUrl === receipt.documentUrl)
      return view(tx, row)
    })
  })
}
