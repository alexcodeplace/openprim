import {
  isVendorNotFoundError,
  isVendorProductNotFoundError,
  isVendorAuthorizationError,
  isVendorStateError,
  isCommissionRateError,
  isVendorAlreadyExistsError,
} from '@openprim/commerce-marketplace'

/** Thrown by reviveVendor / reviveOptionalVendor on malformed wire input. */
export class MarketplaceWireError extends Error {
  override readonly name = 'MarketplaceWireError'
  constructor(message: string) { super(message) }
}
export function isMarketplaceWireError(e: unknown): e is MarketplaceWireError {
  return typeof e === 'object' && e !== null && (e as { name?: string }).name === 'MarketplaceWireError'
}

// Re-export core structural guards so consumers branch write failures without importing core directly.
export {
  isVendorNotFoundError,
  isVendorProductNotFoundError,
  isVendorAuthorizationError,
  isVendorStateError,
  isCommissionRateError,
  isVendorAlreadyExistsError,
}
