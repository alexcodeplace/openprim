import {
  isOrderChargeConflictError,
  isOrderIdempotencyConflictError,
  isOrderIntegrityError,
  isOrderNotChargeableError,
  isOrderNotFoundError,
  isOrderValidationError,
  isRefundExceedsPaidError,
  isImmutableFieldError,
} from '@openprim/commerce-orders/contract'

/** Thrown by reviveOrder/reviveOrderPage on malformed serialized wire input (§3). */
export class OrderWireError extends Error {
  override readonly name = 'OrderWireError'
  constructor(message: string) {
    super(message)
  }
}
export function isOrderWireError(e: unknown): e is OrderWireError {
  return typeof e === 'object' && e !== null && (e as { name?: string }).name === 'OrderWireError'
}

// Re-export the core's structural guards so consumers branch on error kind without instanceof (§4).
export {
  isOrderChargeConflictError,
  isOrderIdempotencyConflictError,
  isOrderIntegrityError,
  isOrderNotChargeableError,
  isOrderNotFoundError,
  isOrderValidationError,
  isRefundExceedsPaidError,
  isImmutableFieldError,
}
