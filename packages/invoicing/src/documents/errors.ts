import { isTransactionCapabilityError } from '@openprim/db'
import { isInvoiceIssuerError } from '../issuers/errors.js'

const statuses = {
  INVOICE_DOCUMENT_INVALID_INPUT: 422, INVOICE_DOCUMENT_NOT_FOUND: 404, INVOICE_DOCUMENT_CONFLICT: 409,
  INVOICE_DOCUMENT_EXCEEDS_ORIGINAL: 422, INVOICE_DOCUMENT_INVALID_STATE: 409,
  INVOICE_DOCUMENT_RECONCILIATION_UNAVAILABLE: 503, INVOICE_DOCUMENT_INTEGRITY: 500,
} as const
export type InvoiceDocumentErrorCode = keyof typeof statuses
export class InvoiceDocumentError extends Error {
  get publicError() { return { code: this.code, status: this.httpStatus } }
  override readonly name = 'InvoiceDocumentError'
  readonly httpStatus: number
  constructor(readonly code: InvoiceDocumentErrorCode, readonly field?: string) {
    super(code)
    this.httpStatus = statuses[code]
  }
}
export function isInvoiceDocumentError(error: unknown): error is InvoiceDocumentError {
  if (!error || typeof error !== 'object') return false
  const value = error as Record<string, unknown>
  return value.name === 'InvoiceDocumentError' && typeof value.code === 'string' && Object.hasOwn(statuses, value.code)
    && value.httpStatus === statuses[value.code as InvoiceDocumentErrorCode] && typeof value.message === 'string'
}
export function invalid(field: string): never { throw new InvoiceDocumentError('INVOICE_DOCUMENT_INVALID_INPUT', field) }
export function integrity(condition: boolean): asserts condition {
  if (!condition) throw new InvoiceDocumentError('INVOICE_DOCUMENT_INTEGRITY')
}
export async function safely<T>(work: () => Promise<T>): Promise<T> {
  try { return await work() }
  catch (error) {
    if (isInvoiceDocumentError(error) || isInvoiceIssuerError(error) || isTransactionCapabilityError(error)) throw error
    throw new InvoiceDocumentError('INVOICE_DOCUMENT_INTEGRITY')
  }
}
