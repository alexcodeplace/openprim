const status = {
  STOCK_RESERVATION_INVALID_INPUT: 422,
  STOCK_RESERVATION_NOT_FOUND: 404,
  STOCK_RESERVATION_CONFLICT: 409,
  STOCK_RESERVATION_INVALID_STATE: 409,
  STOCK_RESERVATION_COMMITMENT_REQUIRED: 409,
  /** Another transaction was in the way and nothing was saved: run the whole transaction again. */
  STOCK_RESERVATION_RETRY: 409,
  STOCK_RESERVATION_INTEGRITY: 500,
} as const
export type StockReservationErrorCode = keyof typeof status
export class StockReservationError extends Error {
  get publicError() { return { code: this.code, status: this.httpStatus } }
  override readonly name = 'StockReservationError'
  readonly httpStatus: number
  constructor(readonly code: StockReservationErrorCode, readonly field?: string, options?: ErrorOptions) {
    super(code, options)
    this.httpStatus = status[code]
  }
}
export function isStockReservationError(error: unknown): error is StockReservationError {
  if (!error || typeof error !== 'object') return false
  const value = error as Record<string, unknown>
  return value.name === 'StockReservationError' && typeof value.code === 'string'
    && Object.hasOwn(status, value.code) && value.httpStatus === status[value.code as StockReservationErrorCode]
    && typeof value.message === 'string'
}
