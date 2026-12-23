import { isTransactionCapabilityError } from '@openprim/db'

const statuses = {
  ISSUER_INVALID_INPUT: 422, ISSUER_NOT_FOUND: 404, ISSUER_CONFLICT: 409,
  ISSUER_VERIFICATION_FAILED: 422, ISSUER_KEY_UNAVAILABLE: 503, ISSUER_INTEGRITY: 500,
} as const
export type InvoiceIssuerErrorCode = keyof typeof statuses
export class InvoiceIssuerError extends Error {
  /** A key that is missing in your settings stays inside. */
  get publicError() { return this.code === 'ISSUER_KEY_UNAVAILABLE' ? null : { code: this.code, status: this.httpStatus } }
  override readonly name = 'InvoiceIssuerError'
  readonly httpStatus: number
  constructor(readonly code: InvoiceIssuerErrorCode, readonly field?: string) {
    super(code)
    this.httpStatus = statuses[code]
  }
}
export function isInvoiceIssuerError(error: unknown): error is InvoiceIssuerError {
  if (!error || typeof error !== 'object') return false
  const value = error as Record<string, unknown>
  return value.name === 'InvoiceIssuerError' && typeof value.code === 'string' && Object.hasOwn(statuses, value.code)
    && value.httpStatus === statuses[value.code as InvoiceIssuerErrorCode] && typeof value.message === 'string'
}
export function invalid(field: string): never { throw new InvoiceIssuerError('ISSUER_INVALID_INPUT', field) }
export async function safely<T>(work: () => Promise<T>): Promise<T> {
  try { return await work() }
  catch (error) {
    if (isInvoiceIssuerError(error) || isTransactionCapabilityError(error)) throw error
    throw new InvoiceIssuerError('ISSUER_INTEGRITY')
  }
}
export function integrity(condition: boolean): asserts condition {
  if (!condition) throw new InvoiceIssuerError('ISSUER_INTEGRITY')
}
