import { isTransactionCapabilityError } from '@openprim/db'
import { isCartValidationError, isMixedCurrencyError } from '../errors.js'

const statuses = { OWNED_CART_INVALID_INPUT: 422, OWNED_CART_CONFLICT: 409, OWNED_CART_INTEGRITY: 500 } as const
export type OwnedCartErrorCode = keyof typeof statuses
export class OwnedCartError extends Error {
  get publicError() { return { code: this.code, status: this.httpStatus } }
  override readonly name = 'OwnedCartError'
  readonly httpStatus: number
  constructor(readonly code: OwnedCartErrorCode, readonly field?: string) { super(code); this.httpStatus = statuses[code] }
}
export function isOwnedCartError(value: unknown): value is OwnedCartError {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return row.name === 'OwnedCartError' && typeof row.code === 'string' && Object.hasOwn(statuses, row.code)
    && row.message === row.code && row.httpStatus === statuses[row.code as OwnedCartErrorCode]
}
export function invalid(field: string): never { throw new OwnedCartError('OWNED_CART_INVALID_INPUT', field) }
export function integrity(condition: boolean): asserts condition {
  if (!condition) throw new OwnedCartError('OWNED_CART_INTEGRITY')
}
export async function safely<T>(work: () => Promise<T>): Promise<T> {
  try { return await work() } catch (error) {
    if (isOwnedCartError(error) || isCartValidationError(error) || isMixedCurrencyError(error) || isTransactionCapabilityError(error)) throw error
    throw new OwnedCartError('OWNED_CART_INTEGRITY')
  }
}
