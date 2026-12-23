import type { DocumentSpec, DocumentType, InvoiceDocumentResult } from '../types.js'
import type { InvoiceProvider } from '../port.js'
import type { InvoiceError } from '../errors.js'
import type { InvoiceIssuerKeyring } from '../issuers/types.js'

export interface PrepareInvoiceDocumentInput {
  issuerId: string
  sourceType: string
  sourceId: string
  originalDocumentId: string | null
  expectedTotalMinor: bigint
  document: Omit<DocumentSpec, 'idempotencyKey'> & { lang: string }
}
export interface PreparedInvoiceDocument {
  id: string
  issuerId: string
  ownerRef: string
  sourceType: string
  sourceId: string
  documentType: DocumentType
  currency: string
  language: string
  totalMinor: bigint
  originalDocumentId: string | null
  createdAt: Date
  state: 'prepared' | 'issuing' | 'reconciliation_required' | 'issued'
  result: InvoiceDocumentResult | null
}
export interface InvoiceDocumentReadRequest {
  idempotencyKey: string
  documentType: DocumentType
  currency: string
  totalMinor: bigint
  /** When the provider was asked for the document. For a reader that has to look through the documents of those days. */
  requestedAt?: Date
}
export interface InvoiceDocumentReader {
  read(credentials: Readonly<Record<string,string>>, request: InvoiceDocumentReadRequest): Promise<
    | { status: 'unknown' }
    | ({ status: 'found'; result: InvoiceDocumentResult } & InvoiceDocumentReadRequest)
  >
}
export interface InvoiceDocumentRuntime {
  keyring: InvoiceIssuerKeyring
  provider: { name: string; adapter: InvoiceProvider; reader?: InvoiceDocumentReader }
}
export interface InvoiceDocumentCursor { createdAt: Date; id: string }
export interface InvoiceDocumentListInput {
  limit: number
  cursor?: InvoiceDocumentCursor
  sourceType?: string
  sourceId?: string
}
export interface InvoiceDocumentPage { items: PreparedInvoiceDocument[]; nextCursor: InvoiceDocumentCursor | null }
export interface IssuePreparedInvoiceResult { document: PreparedInvoiceDocument; error: InvoiceError | null }
