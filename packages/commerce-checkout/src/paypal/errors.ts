/** The refund is saved and may be on its way. The timer finishes it, so nobody should send the money by hand as well. */
export class PaypalRefundOpenError extends Error {
  override readonly name = 'PaypalRefundOpenError'
  readonly code = 'PAYPAL_REFUND_OPEN' as const
  readonly httpStatus = 502 as const

  constructor(readonly context: { orderId: string; operationId: string }, cause: unknown) {
    super(`refund "${context.operationId}" of order ${context.orderId} is saved and gets finished by itself, so do not refund it by hand at PayPal`, { cause })
  }
}

export function isPaypalRefundOpenError(error: unknown): error is PaypalRefundOpenError {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'PAYPAL_REFUND_OPEN'
}
