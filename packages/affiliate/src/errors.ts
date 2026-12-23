export class InsufficientBalanceError extends Error {
  get publicError() { return { code: 'INSUFFICIENT_BALANCE', status: 409 } }
  readonly code = 'INSUFFICIENT_BALANCE' as const
  readonly _affiliateError = 'InsufficientBalanceError' as const

  constructor(
    message: string,
    readonly detail?: {
      requiredMinor: bigint
      availableMinor: bigint
      bucket: 'matured' | 'withdrawable'
    },
  ) {
    super(message)
    this.name = 'InsufficientBalanceError'
  }
}

export function isInsufficientBalanceError(e: unknown): e is InsufficientBalanceError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { _affiliateError?: unknown })._affiliateError === 'InsufficientBalanceError'
  )
}

export class InvalidPayoutAmountError extends Error {
  get publicError() { return { code: 'INVALID_PAYOUT_AMOUNT', status: 422 } }
  readonly code = 'INVALID_PAYOUT_AMOUNT' as const
  readonly _affiliateError = 'InvalidPayoutAmountError' as const

  constructor(readonly amountMinor: bigint) {
    super(`payout amount must be positive; got: ${amountMinor}`)
    this.name = 'InvalidPayoutAmountError'
  }
}

export function isInvalidPayoutAmountError(e: unknown): e is InvalidPayoutAmountError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { _affiliateError?: unknown })._affiliateError === 'InvalidPayoutAmountError'
  )
}

/** The user may not change balances by hand. Nothing was changed. */
export class AdjustmentNotAllowedError extends Error {
  get publicError() { return { code: 'ADJUSTMENT_NOT_ALLOWED', status: 403 } }
  override readonly name = 'AdjustmentNotAllowedError'
  readonly code = 'ADJUSTMENT_NOT_ALLOWED' as const

  constructor() {
    super('changing a balance needs the permission affiliate.manage')
  }
}

export function isAdjustmentNotAllowedError(error: unknown): error is AdjustmentNotAllowedError {
  return (error as { code?: unknown } | null | undefined)?.code === 'ADJUSTMENT_NOT_ALLOWED'
}

export class FraudHoldError extends Error {
  readonly code = 'FRAUD_HOLD' as const
  readonly _affiliateError = 'FraudHoldError' as const

  constructor(
    message: string,
    readonly detail?: { point: string; reason: string },
  ) {
    super(message)
    this.name = 'FraudHoldError'
  }
}

export function isFraudHoldError(e: unknown): e is FraudHoldError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { _affiliateError?: unknown })._affiliateError === 'FraudHoldError'
  )
}
