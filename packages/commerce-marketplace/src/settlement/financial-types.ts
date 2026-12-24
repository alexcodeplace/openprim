import type { PayoutRecipient } from '@openprim/billing/payouts'
import type { ReviewedPayout } from '@openprim/affiliate/payouts'
import type { VendorListInput } from './types.js'

export interface VendorEarning {
  id: string
  purchaseId: string
  orderId: string
  vendorId: string
  ownerUserId: string
  accountId: string
  currency: string
  settlementPolicyRef: string
  originalMinor: bigint
  reversedMinor: bigint
  creditId: string | null
  paidAt: Date
  matureAt: Date
  confirmedAt: Date | null
  withdrawableAt: Date | null
  confirmationRef: string | null
}
export interface VendorEarningsResult { purchaseId: string; items: VendorEarning[] }
export interface VendorEarningPage { items: VendorEarning[]; nextCursor: string | null }
export interface VerifiedVendorDestination {
  vendorId: string
  operationId: string
  provider: string
  currency: string
  recipient: PayoutRecipient
  verifiedOwnerUserId: string
  verificationRef: string
  verifiedAt: Date
}
export interface VendorDestinationView {
  id: string
  vendorId: string
  provider: string
  currency: string
  recipient: PayoutRecipient
  verifiedAt: Date
}
export interface RequestVendorPayoutInput { operationId: string; currency: string; amountMinor: bigint }
export interface VendorPayout extends ReviewedPayout {
  vendorId: string
  destinationId: string
  settlementPolicyRef: string
  operationId: string
  createdAt: Date
}
export interface VendorPayoutPage { items: VendorPayout[]; nextCursor: string | null }

export interface VendorPayoutReviewInput extends VendorListInput { vendorId?: string; state?: VendorPayout['state'] }
