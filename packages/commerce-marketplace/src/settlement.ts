/** Seller-owned onboarding, configuration and immutable terms for shared-account settlement. */
export { applyVendor, getVendorProfile, getAdminVendorProfile, listVendorApplications } from './settlement/profile.js'
export { configureVendorShipping, configureVendorTerms } from './settlement/configure.js'
export { reviewVendor } from './settlement/review.js'
export { createMarketplaceVendorReader } from './settlement/vendor-reader.js'
export { pushMarketplaceSettlementSchema } from './settlement/migrate.js'
export { VendorSettlementError, isVendorSettlementError } from './settlement/errors.js'
export type { VendorSettlementErrorCode } from './settlement/errors.js'
export { vendorProfile, vendorTerms, vendorTermRule, vendorService, vendorReview, vendorAccountLink, settlementSchema, marketplaceSettlementSchema } from './settlement/schema.js'
export type { MarketplaceSettlementSchema } from './settlement/schema.js'
export type { VendorSettlementRule, VendorTerms, VendorProfile, VendorApplicationInput, VendorShippingInput,
  ConfigureVendorTermsInput, ReviewVendorInput, VendorReview, VendorListInput, VendorPage } from './settlement/types.js'

export { reconcileMarketplaceEarnings } from './settlement/earnings.js'
export { getVendorBalances, listVendorEarnings, matureVendorAccount } from './settlement/financial-reads.js'
export { recordVerifiedVendorDestination, getVendorDestinations } from './settlement/destinations.js'
export { requestVendorPayout, getVendorPayout, listVendorPayouts, cancelVendorPayout } from './settlement/payout-requests.js'
export { sendVendorPayout, reconcileVendorPayout } from './settlement/payout-send.js'
export { vendorEarning, vendorEarningItem, vendorDestination, vendorDestinationCurrent, vendorPayout } from './settlement/schema.js'
export type { VendorEarning, VendorEarningsResult, VendorEarningPage, VerifiedVendorDestination, VendorDestinationView,
  RequestVendorPayoutInput, VendorPayout, VendorPayoutPage } from './settlement/financial-types.js'

export { getVendorPayoutForReview, listVendorPayoutsForReview } from './settlement/payout-review.js'
export type { VendorPayoutReviewInput } from './settlement/financial-types.js'
