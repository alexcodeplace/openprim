import { isTransactionCapabilityError } from '@openprim/db'
import { isOrderValidationError, isOrderIntegrityError, isOrderNotChargeableError, isOrderIdempotencyConflictError } from '@openprim/commerce-orders'
import { isOrderFinanceError } from '@openprim/commerce-orders/finance'
import { isInventoryItemNotFoundError, isInventoryValidationError, isOversoldError, isStockReservationError } from '@openprim/commerce-inventory'
import { isPromotionLifecycleError } from '@openprim/commerce-promotions/lifecycle'
import { isAccountError } from '@openprim/ledger/accounts'
import { isProgramConversionError } from '@openprim/affiliate/conversions'
import { isReferralWelcomeError } from '@openprim/affiliate/welcome'
import { isManualShipmentError } from '@openprim/commerce-fulfillment/manual'
import { isShippingQuoteError } from '@openprim/commerce-fulfillment/shipping'
import { isTaxPricingError } from '@openprim/tax/line-pricing'

const statuses = {
  PURCHASE_INVALID_INPUT: 422,
  PURCHASE_NOT_FOUND: 404,
  PURCHASE_CONFLICT: 409,
  PURCHASE_UNAVAILABLE: 409,
  PURCHASE_EXPIRED: 409,
  PURCHASE_INVALID_STATE: 409,
  PURCHASE_INTEGRITY: 500,
} as const
export type PurchaseErrorCode = keyof typeof statuses
export class PurchaseError extends Error {
  get publicError() { return { code: this.code, status: this.httpStatus } }
  override readonly name = 'PurchaseError'
  readonly httpStatus: number
  constructor(readonly code: PurchaseErrorCode, readonly field?: string, message: string = code) {
    super(message)
    this.httpStatus = statuses[code]
  }
}
export function isPurchaseError(error: unknown): error is PurchaseError {
  if (!error || typeof error !== 'object') return false
  const value = error as Record<string, unknown>
  return value.name === 'PurchaseError' && typeof value.code === 'string' && Object.hasOwn(statuses, value.code)
    && value.httpStatus === statuses[value.code as PurchaseErrorCode] && typeof value.message === 'string'
}
export function invalid(field: string): never { throw new PurchaseError('PURCHASE_INVALID_INPUT', field) }
export function integrity(condition: boolean): asserts condition { if (!condition) throw new PurchaseError('PURCHASE_INTEGRITY') }
/** Keep public owner errors recognizable while preventing private SQL/provider details from escaping. */
export async function safely<T>(work: () => Promise<T>): Promise<T> {
  try { return await work() }
  catch (error) {
    if ([isPurchaseError, isTransactionCapabilityError, isOrderValidationError, isOrderIntegrityError,
      isOrderNotChargeableError, isOrderIdempotencyConflictError, isOrderFinanceError, isAccountError,
      isInventoryItemNotFoundError, isInventoryValidationError, isOversoldError, isStockReservationError,
      isPromotionLifecycleError, isProgramConversionError, isReferralWelcomeError, isManualShipmentError,
      isShippingQuoteError, isTaxPricingError].some(test => test(error))) throw error
    throw new PurchaseError('PURCHASE_INTEGRITY')
  }
}
