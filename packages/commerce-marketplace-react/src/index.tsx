export { useVendorProfile, useVendorOrders, useApplyAsVendor, useCreateVendorProduct, useUpdateVendorProduct, type CallState } from './hooks.js'
export type { MarketplaceClient, ApplyAsVendorWire, CreateVendorProductWire } from './client.js'

export {
  MarketplaceWireError,
  isMarketplaceWireError,
  isVendorNotFoundError,
  isVendorProductNotFoundError,
  isVendorAuthorizationError,
  isVendorStateError,
  isCommissionRateError,
  isVendorAlreadyExistsError,
} from './errors.js'

export { reviveVendor, reviveOptionalVendor } from './revive.js'

// Composed revive helpers re-exported so a host using only
// marketplace-react can revive vendor order lists / product rows without
// importing the orders-react / catalog-react siblings directly.
export { reviveOrderPage, type VendorOrderView } from '@openprim/commerce-orders-react'
export { reviveProduct } from '@openprim/commerce-catalog-react'
