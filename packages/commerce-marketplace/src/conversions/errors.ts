import { isTransactionCapabilityError } from '@openprim/db'
import { isFraudContextError } from '@openprim/affiliate/fraud'
import { isAccountError } from '@openprim/ledger/accounts'

const statuses = {
  CONVERSION_INVALID_INPUT: 422,
  CONVERSION_NOT_FOUND: 404,
  CONVERSION_CONFLICT: 409,
  CONVERSION_POLICY_INVALID: 422,
  CONVERSION_INTEGRITY: 500,
} as const
export type ProgramConversionErrorCode = keyof typeof statuses
export class ProgramConversionError extends Error {
  get publicError() { return { code: this.code, status: this.httpStatus } }
  override readonly name = 'ProgramConversionError'
  readonly httpStatus: number
  constructor(readonly code: ProgramConversionErrorCode, readonly field?: string) {
    super(code)
    this.httpStatus = statuses[code]
  }
}
export function isProgramConversionError(error: unknown): error is ProgramConversionError {
  if (!error || typeof error !== 'object') return false
  const value = error as Record<string, unknown>
  return value.name === 'ProgramConversionError' && typeof value.code === 'string'
    && Object.hasOwn(statuses, value.code)
    && value.httpStatus === statuses[value.code as ProgramConversionErrorCode]
    && typeof value.message === 'string'
}
export function invalid(field: string): never { throw new ProgramConversionError('CONVERSION_INVALID_INPUT', field) }
export async function safely<T>(work: () => Promise<T>): Promise<T> {
  try { return await work() }
  catch (error) {
    if (isProgramConversionError(error) || isAccountError(error) || isTransactionCapabilityError(error)) throw error
    // What the app gave for the fraud checks is missing or wrong, and the field says what.
    if (isFraudContextError(error)) throw new ProgramConversionError('CONVERSION_INVALID_INPUT', error.field)
    throw new ProgramConversionError('CONVERSION_INTEGRITY')
  }
}
