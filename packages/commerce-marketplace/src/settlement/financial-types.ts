import type { PayoutRecipient } from '@openprim/billing/payouts'
import type { ReviewedPayout } from '@openprim/affiliate/payouts'
import type { SellerListInput } from './types.js'

export interface SellerEarning {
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
export interface SellerEarningsResult { purchaseId: string; items: SellerEarning[] }
export interface SellerEarningPage { items: SellerEarning[]; nextCursor: string | null }
export interface VerifiedSellerDestination {
  vendorId: string
  operationId: string
  provider: string
  currency: string
  recipient: PayoutRecipient
  verifiedOwnerUserId: string
  verificationRef: string
  verifiedAt: Date
}
export interface SellerDestinationView {
  id: string
  vendorId: string
  provider: string
  currency: string
  recipient: PayoutRecipient
  verifiedAt: Date
}
export interface RequestSellerPayoutInput { operationId: string; currency: string; amountMinor: bigint }
export interface SellerPayout extends ReviewedPayout {
  vendorId: string
  destinationId: string
  settlementPolicyRef: string
  operationId: string
  createdAt: Date
}
export interface SellerPayoutPage { items: SellerPayout[]; nextCursor: string | null }

export interface SellerPayoutReviewInput extends SellerListInput { vendorId?: string; state?: SellerPayout['state'] }
