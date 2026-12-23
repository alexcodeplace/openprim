export class RefundExceedsPaidError extends Error {
  get publicError() { return { code: 'REFUND_EXCEEDS_PAID', status: 422 } }
  override readonly name = 'RefundExceedsPaidError'
  readonly code = 'REFUND_EXCEEDS_PAID' as const
  readonly httpStatus = 422 as const

  constructor(
    message: string,
    readonly context: { chargeKey: string; amount: number },
  ) {
    super(message)
  }
}

/**
 * `settleCharge` found a durable `pending` charge intent already owning this
 * chargeKey — a concurrent in-flight attempt or a prior crash (floor #6). This
 * call does NOT charge again (a re-charge risks a double-charge: provider dedup
 * windows may be short). Recovery is `reconcileCharge`, driven by the
 * host's `listUnsettledIntents` sweep. 409 = the in-flight conflict.
 */
export class ChargeIntentPendingError extends Error {
  get publicError() { return { code: 'CHARGE_INTENT_PENDING', status: 409 } }
  override readonly name = 'ChargeIntentPendingError'
  readonly code = 'CHARGE_INTENT_PENDING' as const
  readonly httpStatus = 409 as const

  constructor(readonly chargeKey: string) {
    super(
      `a charge intent for "${chargeKey}" is already in-flight or stuck pending; ` +
        'reconcile it (do not re-charge)',
    )
  }
}

/**
 * `settleCharge` was asked for another amount than the one that was paid under this `chargeKey`. `context` has what was paid. An
 * order that changed after its payment needs a new charge for the rest, or a refund.
 */
export class ChargeConflictError extends Error {
  get publicError() { return { code: 'CHARGE_CONFLICT', status: 409 } }
  override readonly name = 'ChargeConflictError'
  readonly code = 'CHARGE_CONFLICT' as const
  readonly httpStatus = 409 as const

  constructor(readonly context: { chargeKey: string; amount: number; currency: string }) {
    super(`charge "${context.chargeKey}" was paid with ${context.amount} ${context.currency}, and the request is for something else`)
  }
}

export function isChargeConflictError(error: unknown): error is ChargeConflictError {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'CHARGE_CONFLICT'
}

export class WebhookVerificationError extends Error {
  override readonly name = 'WebhookVerificationError'
  readonly code = 'WEBHOOK_VERIFICATION_FAILED' as const
  readonly httpStatus = 400 as const

  constructor(message: string) {
    super(message)
  }
}

export class InvalidAmountError extends Error {
  override readonly name = 'InvalidAmountError'
  readonly code = 'INVALID_AMOUNT' as const
  readonly httpStatus = 422 as const

  constructor(
    message: string,
    readonly context: { value: number | string; field?: string },
  ) {
    super(message)
  }
}

export class InvalidRequestError extends Error {
  override readonly name = 'InvalidRequestError'
  readonly code = 'INVALID_REQUEST' as const
  readonly httpStatus = 422 as const

  constructor(
    message: string,
    readonly context: { field: string },
  ) {
    super(message)
  }
}

/** This charge cannot be paid any more. Charge again with a new `chargeKey`. */
export class ChargeFailedError extends Error {
  get publicError() { return { code: 'CHARGE_FAILED', status: 402 } }
  override readonly name = 'ChargeFailedError'
  readonly code = 'CHARGE_FAILED' as const
  readonly httpStatus = 402 as const

  constructor(readonly context: { chargeKey: string; providerRef: string; status: string }) {
    super(`charge "${context.chargeKey}" failed: ${context.providerRef} status=${context.status}`)
  }
}

export function isChargeFailedError(error: unknown): error is ChargeFailedError {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'CHARGE_FAILED'
}

export class RefundFailedError extends Error {
  get publicError() { return { code: 'REFUND_FAILED', status: 502 } }
  override readonly name = 'RefundFailedError'
  readonly code = 'REFUND_FAILED' as const
  readonly httpStatus = 502 as const

  constructor(readonly context: { chargeKey: string; providerRef: string; status: string }) {
    super(
      `refund ${context.providerRef} for "${context.chargeKey}" failed: status=${context.status}`,
    )
  }
}

/** The payment or refund may be booked already, and this ledger can't tell. Nothing was booked. */
export class LedgerOutdatedError extends Error {
  override readonly name = 'LedgerOutdatedError'
  readonly code = 'LEDGER_OUTDATED' as const

  constructor() {
    super('Nothing was booked, because this ledger can not tell whether the money is booked already under another key. '
      + 'Install @openprim/ledger 0.1.9 or later: npm install @openprim/ledger@latest. '
      + 'If you pass your own function around appendEntry, give it appendEntry.knowsSameAs too, with Object.assign.')
  }
}

export function isLedgerOutdatedError(error: unknown): error is LedgerOutdatedError {
  return (error as { code?: unknown } | null | undefined)?.code === 'LEDGER_OUTDATED'
}

export class UnsupportedOperation extends Error {
  get publicError() { return { code: 'UNSUPPORTED_OPERATION', status: 422 } }
  override readonly name = 'UnsupportedOperation'
  readonly code = 'UNSUPPORTED_OPERATION' as const
  readonly httpStatus = 422 as const

  constructor(
    readonly operation: string,
    readonly provider: string,
  ) {
    super(`${provider} does not support ${operation}`)
  }
}

export function isUnsupportedOperation(error: unknown): error is UnsupportedOperation {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'UNSUPPORTED_OPERATION'
  )
}

export class InvalidKeyComponentError extends Error {
  override readonly name = 'InvalidKeyComponentError'
  readonly code = 'INVALID_KEY_COMPONENT' as const
  readonly httpStatus = 422 as const

  constructor(
    message: string,
    readonly context: { field: string; value: string },
  ) {
    super(message)
  }
}
