/** The refund is saved and may be on its way. The timer finishes it, so nobody should send the money by hand as well. */
export class RefundOpenError extends Error {
  get publicError() { return { code: 'REFUND_OPEN', status: 502 } }
  override readonly name = 'RefundOpenError'
  readonly code = 'REFUND_OPEN' as const
  readonly httpStatus = 502 as const

  constructor(readonly context: { orderId: string; operationId: string }, cause: unknown) {
    super(`refund "${context.operationId}" of order ${context.orderId} is saved and gets finished by itself, so do not refund it by hand`, { cause })
  }
}

export function isRefundOpenError(error: unknown): error is RefundOpenError {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'REFUND_OPEN'
}
