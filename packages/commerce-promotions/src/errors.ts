export class PromoValidationError extends Error {
  get publicError() { return { code: 'PROMO_VALIDATION', status: 422 } }
  override readonly name = 'PromoValidationError'
  readonly code = 'PROMO_VALIDATION' as const

  constructor(readonly field: string) {
    super(`promo validation failed: ${field}`)
  }
}

const STATUS = {
  PROMOTION_INVALID_INPUT: 422,
  PROMOTION_NOT_FOUND: 404,
  PROMOTION_CONFLICT: 409,
  PROMOTION_POLICY_LOCKED: 409,
  PROMOTION_INTEGRITY: 500,
} as const
export type PromotionErrorCode = keyof typeof STATUS

/** What stops a call that saves something. A code that doesn't fit the cart is no error, but the answer `{ ok: false, reason }`. */
export class PromotionError extends Error {
  get publicError() { return { code: this.code, status: STATUS[this.code] } }
  override readonly name = 'PromotionError'

  constructor(readonly code: PromotionErrorCode, readonly field?: string) {
    super(field ? `${code}: ${field}` : code)
  }
}

export function isPromotionError(error: unknown): error is PromotionError {
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown }
  return name === 'PromotionError' && typeof code === 'string' && Object.hasOwn(STATUS, code)
}

export function invalid(field: string): never { throw new PromotionError('PROMOTION_INVALID_INPUT', field) }

export function isPromoValidationError(e: unknown): e is PromoValidationError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'PromoValidationError' &&
    (e as { code?: unknown }).code === 'PROMO_VALIDATION'
  )
}
