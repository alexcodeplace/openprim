const STATUS = {
  /** The owner has a subscription, or has agreed to one that isn't paid yet. */
  ALREADY_SUBSCRIBED: 409,
  /** There is nothing to change or cancel. */
  NO_SUBSCRIPTION: 404,
  /** The last payment failed or isn't there yet. Show `payPage` first, or cancel. */
  SUBSCRIPTION_NOT_PAID: 409,
  /** Another request is starting one for the same owner. Try again. */
  SUBSCRIPTION_BUSY: 409,
} as const

export type SubscriptionErrorCode = keyof typeof STATUS

export class SubscriptionError extends Error {
  override readonly name = 'SubscriptionError'
  readonly httpStatus: number

  constructor(readonly code: SubscriptionErrorCode, message: string, readonly context: { owner: string }) {
    super(message)
    this.httpStatus = STATUS[code]
  }

  get publicError() { return { code: this.code, status: this.httpStatus } }
}

export function isSubscriptionError(error: unknown, code?: SubscriptionErrorCode): error is SubscriptionError {
  const found = (error as { code?: unknown } | null | undefined)?.code
  return code === undefined ? typeof found === 'string' && found in STATUS : found === code
}
