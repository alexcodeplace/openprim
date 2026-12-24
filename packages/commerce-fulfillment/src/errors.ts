export class FulfillmentValidationError extends Error {
  get publicError() { return { code: 'FULFILLMENT_VALIDATION', status: 422 } }
  override readonly name = 'FulfillmentValidationError'
  readonly code = 'FULFILLMENT_VALIDATION' as const

  constructor(readonly field: string) {
    super(`fulfillment validation failed: ${field}`)
  }
}

export class VoucherAlreadyRedeemedError extends Error {
  get publicError() { return { code: 'VOUCHER_ALREADY_REDEEMED', status: 409 } }
  override readonly name = 'VoucherAlreadyRedeemedError'
  readonly code = 'VOUCHER_ALREADY_REDEEMED' as const
  readonly httpStatus = 409 as const

  constructor(readonly voucherId: string) {
    super(`voucher already redeemed: ${voucherId}`)
  }
}

export class VoucherExpiredError extends Error {
  get publicError() { return { code: 'VOUCHER_EXPIRED', status: 422 } }
  override readonly name = 'VoucherExpiredError'
  readonly code = 'VOUCHER_EXPIRED' as const
  readonly httpStatus = 422 as const

  constructor(readonly voucherId: string) {
    super(`voucher expired: ${voucherId}`)
  }
}

const VOUCHER_CODES = {
  VOUCHER_CODE_INVALID: 'this is no code of a voucher',
  VOUCHER_CODE_EXPIRED: 'this code is too old, so show a new one',
}

/** What was scanned is no code of yours, or it was shown too long ago. The voucher itself can still be good. */
export class VoucherCodeError extends Error {
  get publicError() { return { code: this.code, status: 422 } }
  override readonly name = 'VoucherCodeError'
  readonly httpStatus = 422 as const

  constructor(readonly code: keyof typeof VOUCHER_CODES) {
    super(VOUCHER_CODES[code])
  }
}

export function isVoucherCodeError(e: unknown): e is VoucherCodeError {
  return e instanceof Error && e.name === 'VoucherCodeError' && Object.hasOwn(VOUCHER_CODES, (e as { code?: string }).code ?? '')
}

export class VoucherWrongVendorError extends Error {
  get publicError() { return { code: 'VOUCHER_WRONG_VENDOR', status: 403 } }
  override readonly name = 'VoucherWrongVendorError'
  readonly code = 'VOUCHER_WRONG_VENDOR' as const
  readonly httpStatus = 403 as const

  constructor(
    readonly context: { voucherId: string; scanningVendorId: string },
  ) {
    super(
      `voucher wrong vendor: ${context.voucherId} (scanning ${context.scanningVendorId})`,
    )
  }
}

/**
 * The buyer got their money back for this voucher. With `pending` the refund is still under way, and the voucher can be used again
 * if the payment provider refuses it.
 */
export class VoucherRefundedError extends Error {
  get publicError() { return { code: 'VOUCHER_REFUNDED', status: 409 } }
  override readonly name = 'VoucherRefundedError'
  readonly code = 'VOUCHER_REFUNDED' as const
  readonly httpStatus = 409 as const

  constructor(readonly voucherId: string, readonly pending: boolean) {
    super(`voucher ${pending ? 'is being refunded' : 'was refunded'}: ${voucherId}`)
  }
}

/** The buyer got their money back for this download. `pending` is the same as for a voucher. */
export class DownloadRefundedError extends Error {
  get publicError() { return { code: 'DOWNLOAD_REFUNDED', status: 409 } }
  override readonly name = 'DownloadRefundedError'
  readonly code = 'DOWNLOAD_REFUNDED' as const
  readonly httpStatus = 409 as const

  constructor(readonly grantId: string, readonly pending: boolean) {
    super(`download ${pending ? 'is being refunded' : 'was refunded'}: ${grantId}`)
  }
}

export class LabelPurchaseError extends Error {
  get publicError() { return { code: 'LABEL_PURCHASE', status: 502 } }
  override readonly name = 'LabelPurchaseError'
  readonly code = 'LABEL_PURCHASE' as const
  readonly httpStatus = 502 as const

  constructor(readonly shipmentId: string, readonly detail: string) {
    super(`label purchase failed for shipment ${shipmentId}: ${detail}`)
  }
}

export class UnfulfillableLineError extends Error {
  get publicError() { return { code: 'UNFULFILLABLE_LINE', status: 422 } }
  override readonly name = 'UnfulfillableLineError'
  readonly code = 'UNFULFILLABLE_LINE' as const
  readonly httpStatus = 422 as const

  constructor(
    readonly context: { orderId: string; lineId: string; kind: string },
  ) {
    super(
      `unfulfillable line: order ${context.orderId}, line ${context.lineId}, kind ${context.kind}`,
    )
  }
}

export class DownloadNotFoundError extends Error {
  get publicError() { return { code: 'DOWNLOAD_NOT_FOUND', status: 404 } }
  override readonly name = 'DownloadNotFoundError'
  readonly code = 'DOWNLOAD_NOT_FOUND' as const
  readonly httpStatus = 404 as const

  constructor(readonly grantId: string) {
    super(`download not found: ${grantId}`)
  }
}

export function isFulfillmentValidationError(
  e: unknown,
): e is FulfillmentValidationError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'FulfillmentValidationError' &&
    (e as { code?: unknown }).code === 'FULFILLMENT_VALIDATION'
  )
}

export function isVoucherAlreadyRedeemedError(
  e: unknown,
): e is VoucherAlreadyRedeemedError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'VoucherAlreadyRedeemedError' &&
    (e as { code?: unknown }).code === 'VOUCHER_ALREADY_REDEEMED'
  )
}

export function isVoucherExpiredError(e: unknown): e is VoucherExpiredError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'VoucherExpiredError' &&
    (e as { code?: unknown }).code === 'VOUCHER_EXPIRED'
  )
}

export function isVoucherWrongVendorError(
  e: unknown,
): e is VoucherWrongVendorError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'VoucherWrongVendorError' &&
    (e as { code?: unknown }).code === 'VOUCHER_WRONG_VENDOR'
  )
}

export function isVoucherRefundedError(e: unknown): e is VoucherRefundedError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'VoucherRefundedError' &&
    (e as { code?: unknown }).code === 'VOUCHER_REFUNDED'
  )
}

export function isDownloadRefundedError(e: unknown): e is DownloadRefundedError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'DownloadRefundedError' &&
    (e as { code?: unknown }).code === 'DOWNLOAD_REFUNDED'
  )
}

export function isLabelPurchaseError(e: unknown): e is LabelPurchaseError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'LabelPurchaseError' &&
    (e as { code?: unknown }).code === 'LABEL_PURCHASE'
  )
}

export function isUnfulfillableLineError(
  e: unknown,
): e is UnfulfillableLineError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'UnfulfillableLineError' &&
    (e as { code?: unknown }).code === 'UNFULFILLABLE_LINE'
  )
}

export function isDownloadNotFoundError(
  e: unknown,
): e is DownloadNotFoundError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'DownloadNotFoundError' &&
    (e as { code?: unknown }).code === 'DOWNLOAD_NOT_FOUND'
  )
}
