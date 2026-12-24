import { isProgramConversionError } from '../conversions/errors.js'
import { isTransactionCapabilityError } from '@openprim/db'
import { isAccountError } from '@openprim/ledger/accounts'
import { isPromotionError } from '@openprim/commerce-promotions'
import { isFraudContextError } from '@openprim/affiliate/fraud'

const statuses = {
  WELCOME_INVALID_INPUT: 422,
  WELCOME_NOT_FOUND: 404,
  WELCOME_CONFLICT: 409,
  WELCOME_INTEGRITY: 500,
  WELCOME_REVIEW_REQUIRED: 409,
} as const
export type ReferralWelcomeErrorCode = keyof typeof statuses
export class ReferralWelcomeError extends Error {
  get publicError() { return { code: this.code, status: this.httpStatus } }
  override readonly name = 'ReferralWelcomeError'
  readonly httpStatus: number
  constructor(readonly code: ReferralWelcomeErrorCode, readonly field?: string) {
    super(code)
    this.httpStatus = statuses[code]
  }
}
export function isReferralWelcomeError(error: unknown): error is ReferralWelcomeError {
  if (!error || typeof error !== 'object') return false
  const value = error as Record<string, unknown>
  return value.name === 'ReferralWelcomeError' && typeof value.code === 'string'
    && Object.hasOwn(statuses, value.code)
    && value.httpStatus === statuses[value.code as ReferralWelcomeErrorCode] && typeof value.message === 'string'
}
export function invalid(field: string): never { throw new ReferralWelcomeError('WELCOME_INVALID_INPUT', field) }
export async function safely<T>(work: () => Promise<T>): Promise<T> {
  try { return await work() }
  catch (error) {
    if (isReferralWelcomeError(error) || isTransactionCapabilityError(error) || isAccountError(error)
      || isPromotionError(error) || isProgramConversionError(error)) throw error
    // What the app gave for the fraud checks is missing or wrong, and the field says what.
    if (isFraudContextError(error)) throw new ReferralWelcomeError('WELCOME_INVALID_INPUT', error.field)
    throw new ReferralWelcomeError('WELCOME_INTEGRITY')
  }
}
