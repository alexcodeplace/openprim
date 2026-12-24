import { isVendorNotFoundError, isVendorAuthorizationError, isVendorStateError, isVendorAlreadyExistsError, isCommissionRateError } from '../errors.js'
import { isTransactionCapabilityError } from '@openprim/db'
import { isAccountError } from '@openprim/ledger/accounts'
import { isPayoutError } from '@openprim/billing/payouts'
import { isPurchaseError } from '../purchase.js'
import { isOrderFinanceError } from '@openprim/commerce-orders/finance'

const statuses = { SELLER_INVALID_INPUT: 422, SELLER_NOT_FOUND: 404, SELLER_FORBIDDEN: 403,
  SELLER_CONFLICT: 409, SELLER_UNCONFIGURED: 409, SELLER_INVALID_STATE: 409, SELLER_INTEGRITY: 500 } as const
export type VendorSettlementErrorCode = keyof typeof statuses
export class VendorSettlementError extends Error {
  get publicError() { return { code: this.code, status: this.httpStatus } }
  override readonly name = 'VendorSettlementError'
  readonly httpStatus: number
  constructor(readonly code: VendorSettlementErrorCode, readonly field?: string) { super(code); this.httpStatus = statuses[code] }
}
export function isVendorSettlementError(error: unknown): error is VendorSettlementError {
  if (!error || typeof error !== 'object') return false
  const value = error as Record<string, unknown>
  return value.name === 'VendorSettlementError' && typeof value.code === 'string' && Object.hasOwn(statuses, value.code)
    && value.httpStatus === statuses[value.code as VendorSettlementErrorCode] && typeof value.message === 'string'
}
export function invalid(field: string): never { throw new VendorSettlementError('SELLER_INVALID_INPUT', field) }
export function integrity(condition: boolean): asserts condition { if (!condition) throw new VendorSettlementError('SELLER_INTEGRITY') }
export async function safely<T>(work: () => Promise<T>): Promise<T> {
  try { return await work() }
  catch (error) {
    if (isVendorSettlementError(error) || isTransactionCapabilityError(error) || isAccountError(error)
      || isPayoutError(error) || isPurchaseError(error) || isOrderFinanceError(error)
      || isVendorNotFoundError(error) || isVendorAuthorizationError(error) || isVendorStateError(error)
      || isVendorAlreadyExistsError(error) || isCommissionRateError(error)) throw error
    throw new VendorSettlementError('SELLER_INTEGRITY')
  }
}
