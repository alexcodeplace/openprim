import {
  OrderChargeConflictError,
  OrderIdempotencyConflictError,
  OrderNotFoundError,
  isOrderChargeConflictError,
  isOrderIdempotencyConflictError,
  isOrderNotFoundError,
} from '@openprim/commerce-orders'
import type { PromoRejectReason } from '@openprim/commerce-promotions'
import type { StaleSplit } from './types.js'

export type CheckoutValidationReason =
  | 'INVALID_INPUT'
  | 'EMPTY_CART'
  | 'STALE_ITEMS'
  | 'CURRENCY_MISMATCH'
  | 'INVALID_CHARGE_KEY'
  | 'UNKNOWN_COUNTRY'
  | 'INVALID_QTY'
  /** The promo code doesn't work for this cart. `promo` says why. */
  | 'PROMO_REJECTED'
  /** The buyer has to choose how it is shipped. */
  | 'DELIVERY_REQUIRED'
  /** The buyer saw another total. `total` is the new one. Show it, and ask again. */
  | 'TOTAL_CHANGED'

function httpStatusForCheckoutValidation(
  reason: CheckoutValidationReason,
): 400 | 409 | 422 {
  switch (reason) {
    case 'INVALID_INPUT':
    case 'EMPTY_CART':
    case 'INVALID_CHARGE_KEY':
    case 'INVALID_QTY':
      return 400
    case 'STALE_ITEMS':
    case 'TOTAL_CHANGED':
      return 409
    case 'CURRENCY_MISMATCH':
    case 'UNKNOWN_COUNTRY':
    case 'PROMO_REJECTED':
    case 'DELIVERY_REQUIRED':
      return 422
  }
}

export class CheckoutValidationError extends Error {
  get publicError() { return { code: this.code, status: this.httpStatus } }
  /** The input to look at again, for your form. */
  get field(): string | undefined {
    return this.reason === 'PROMO_REJECTED' ? 'promoCode' : this.reason === 'DELIVERY_REQUIRED' ? 'delivery' : undefined
  }
  override readonly name = 'CheckoutValidationError'
  readonly code = 'CHECKOUT_VALIDATION' as const
  readonly httpStatus: 400 | 409 | 422

  constructor(
    readonly reason: CheckoutValidationReason,
    readonly stale?: StaleSplit,
    readonly promo?: PromoRejectReason,
    readonly total?: bigint,
  ) {
    super(`checkout validation failed: ${reason}`)
    this.httpStatus = httpStatusForCheckoutValidation(reason)
  }
}

export class OrderNotChargeableError extends Error {
  get publicError() { return { code: 'ORDER_NOT_CHARGEABLE', status: 409 } }
  override readonly name = 'OrderNotChargeableError'
  readonly code = 'ORDER_NOT_CHARGEABLE' as const
  readonly httpStatus = 409 as const

  constructor(readonly orderId: string) {
    super(`order not chargeable: ${orderId}`)
  }
}

export class PaymentFailedError extends Error {
  get publicError() { return { code: 'PAYMENT_FAILED', status: 402 } }
  override readonly name = 'PaymentFailedError'
  readonly code = 'PAYMENT_FAILED' as const
  readonly httpStatus = 402 as const

  constructor(readonly cause: unknown) {
    super('payment failed')
  }
}

/**
 * The cart has an order already, and nobody can say yet whether its payment came. Nothing was started. Try again in a moment, with the
 * same request.
 */
export class PaymentUnclearError extends Error {
  get publicError() { return { code: 'PAYMENT_UNCLEAR', status: 503 } }
  override readonly name = 'PaymentUnclearError'
  readonly code = 'PAYMENT_UNCLEAR' as const
  readonly httpStatus = 503 as const

  constructor(readonly orderId: string | null, cause?: unknown) {
    super('an earlier payment for this cart may be under way', { cause })
  }
}

export function isPaymentUnclearError(error: unknown): error is PaymentUnclearError {
  return (error as { code?: unknown } | null | undefined)?.code === 'PAYMENT_UNCLEAR'
}

/** A checkout is missing on this server. That is for the developer: sending the request again does not help. */
export class CheckoutSetupError extends Error {
  override readonly name = 'CheckoutSetupError'
  readonly code = 'CHECKOUT_SETUP' as const
}

export class FulfillmentIncompleteError extends Error {
  override readonly name = 'FulfillmentIncompleteError'
  readonly code = 'FULFILLMENT_INCOMPLETE' as const
  readonly httpStatus = 500 as const

  constructor(
    readonly context: {
      orderId: string
      overall: 'partial' | 'unfulfillable'
      failures: { lineId: string; error: string }[]
    },
  ) {
    super(`fulfillment incomplete for order ${context.orderId}: ${context.overall}`)
  }
}

export {
  OrderChargeConflictError,
  OrderIdempotencyConflictError,
  OrderNotFoundError,
  isOrderChargeConflictError,
  isOrderIdempotencyConflictError,
  isOrderNotFoundError,
}

export function isCheckoutValidationError(e: unknown): e is CheckoutValidationError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'CheckoutValidationError' &&
    (e as { code?: unknown }).code === 'CHECKOUT_VALIDATION'
  )
}

export function isOrderNotChargeableError(e: unknown): e is OrderNotChargeableError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'OrderNotChargeableError' &&
    (e as { code?: unknown }).code === 'ORDER_NOT_CHARGEABLE'
  )
}

export function isPaymentFailedError(e: unknown): e is PaymentFailedError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'PaymentFailedError' &&
    (e as { code?: unknown }).code === 'PAYMENT_FAILED'
  )
}

export function isFulfillmentIncompleteError(e: unknown): e is FulfillmentIncompleteError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'FulfillmentIncompleteError' &&
    (e as { code?: unknown }).code === 'FULFILLMENT_INCOMPLETE'
  )
}

/** No resource ID or session detail is exposed for a mismatched request identity. */
export class CheckoutRequestConflictError extends Error {
  get publicError() { return { code: 'CHECKOUT_REQUEST_CONFLICT', status: 409 } }
  override readonly name = 'CheckoutRequestConflictError'
  readonly code = 'CHECKOUT_REQUEST_CONFLICT' as const
  readonly httpStatus = 409 as const
  constructor() { super('checkout request conflicts with the existing intent') }
}

export function isCheckoutRequestConflictError(error: unknown): error is CheckoutRequestConflictError {
  return typeof error === 'object' && error !== null
    && 'name' in error && error.name === 'CheckoutRequestConflictError'
    && 'code' in error && error.code === 'CHECKOUT_REQUEST_CONFLICT'
}

/** Only the verified owner receives the legacy order ID needed for status recovery. */
export class CheckoutReplayUnavailableError extends Error {
  get publicError() { return { code: 'CHECKOUT_REPLAY_UNAVAILABLE', status: 409 } }
  override readonly name = 'CheckoutReplayUnavailableError'
  readonly code = 'CHECKOUT_REPLAY_UNAVAILABLE' as const
  readonly httpStatus = 409 as const
  constructor(readonly orderId: string) { super('recover the existing checkout through its order status') }
}

export function isCheckoutReplayUnavailableError(error: unknown): error is CheckoutReplayUnavailableError {
  return typeof error === 'object' && error !== null
    && 'name' in error && error.name === 'CheckoutReplayUnavailableError'
    && 'code' in error && error.code === 'CHECKOUT_REPLAY_UNAVAILABLE'
    && 'orderId' in error && typeof error.orderId === 'string'
}
