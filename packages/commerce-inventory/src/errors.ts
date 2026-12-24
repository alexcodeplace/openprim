export class OversoldError extends Error {
  get publicError() { return { code: 'OVERSOLD', status: 409 } }
  override readonly name = 'OversoldError'
  readonly code = 'OVERSOLD' as const

  constructor(
    readonly variantId: string,
    readonly requested: number,
  ) {
    super(`oversold: variant ${variantId}, requested ${requested}`)
  }
}

export class InventoryValidationError extends Error {
  get publicError() { return { code: 'INVENTORY_VALIDATION', status: 422 } }
  override readonly name = 'InventoryValidationError'
  readonly code = 'INVENTORY_VALIDATION' as const

  constructor(readonly field: string) {
    super(`inventory validation failed: ${field}`)
  }
}

export class InventoryItemNotFoundError extends Error {
  get publicError() { return { code: 'INVENTORY_ITEM_NOT_FOUND', status: 404 } }
  override readonly name = 'InventoryItemNotFoundError'
  readonly code = 'INVENTORY_ITEM_NOT_FOUND' as const

  constructor(readonly variantId: string) {
    super(`inventory item not found: ${variantId}`)
  }
}

/** More would come back than was sold: on the hold or order line, or of the product at all. */
export class ReturnExceedsSoldError extends Error {
  get publicError() { return { code: 'RETURN_EXCEEDS_SOLD', status: 409 } }
  override readonly name = 'ReturnExceedsSoldError'
  readonly code = 'RETURN_EXCEEDS_SOLD' as const
  readonly variantId: string
  readonly requested: number
  readonly sold: number
  /** What came back from there before. */
  readonly returned: number

  constructor(context: { variantId: string; requested: number; sold: number; returned: number }) {
    super(`return exceeds sold: variant ${context.variantId}, requested ${context.requested}, sold ${context.sold}, returned before ${context.returned}`)
    this.variantId = context.variantId
    this.requested = context.requested
    this.sold = context.sold
    this.returned = context.returned
  }
}

export function isReturnExceedsSoldError(e: unknown): e is ReturnExceedsSoldError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'ReturnExceedsSoldError' &&
    (e as { code?: unknown }).code === 'RETURN_EXCEEDS_SOLD'
  )
}

export function isOversoldError(e: unknown): e is OversoldError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'OversoldError' &&
    (e as { code?: unknown }).code === 'OVERSOLD'
  )
}

export function isInventoryValidationError(e: unknown): e is InventoryValidationError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'InventoryValidationError' &&
    (e as { code?: unknown }).code === 'INVENTORY_VALIDATION'
  )
}

export function isInventoryItemNotFoundError(e: unknown): e is InventoryItemNotFoundError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'InventoryItemNotFoundError' &&
    (e as { code?: unknown }).code === 'INVENTORY_ITEM_NOT_FOUND'
  )
}
