import { isTransactionCapabilityError } from '@openprim/db'
import { isPromoQuotaExhaustedError, isPromoValidationError } from '../errors.js'
import type { PromotionRejectionReason } from './types.js'

const statuses = {
  PROMOTION_INVALID_INPUT: 422,
  PROMOTION_NOT_FOUND: 404,
  PROMOTION_CONFLICT: 409,
  PROMOTION_POLICY_LOCKED: 409,
  PROMOTION_REJECTED: 422,
  PROMOTION_INVALID_STATE: 409,
  PROMOTION_INTEGRITY: 500,
} as const
export type PromotionLifecycleErrorCode = keyof typeof statuses
export class PromotionLifecycleError extends Error {
  get publicError() { return { code: this.code, status: this.httpStatus } }
  override readonly name = 'PromotionLifecycleError'
  readonly httpStatus: number
  constructor(readonly code: PromotionLifecycleErrorCode, readonly field?: string, readonly reason?: PromotionRejectionReason) {
    super(code)
    this.httpStatus = statuses[code]
  }
}
export function isPromotionLifecycleError(error: unknown): error is PromotionLifecycleError {
  if (!error || typeof error !== 'object') return false
  const value = error as Record<string, unknown>
  return value.name === 'PromotionLifecycleError' && typeof value.code === 'string'
    && Object.hasOwn(statuses, value.code)
    && value.httpStatus === statuses[value.code as PromotionLifecycleErrorCode]
    && typeof value.message === 'string'
}
export async function safely<T>(work: () => Promise<T>): Promise<T> {
  try { return await work() }
  catch (error) {
    if (isPromotionLifecycleError(error) || isTransactionCapabilityError(error)
      || isPromoValidationError(error) || isPromoQuotaExhaustedError(error)) throw error
    throw new PromotionLifecycleError('PROMOTION_INTEGRITY')
  }
}
export function invalid(field: string): never { throw new PromotionLifecycleError('PROMOTION_INVALID_INPUT', field) }
