import type { Address } from '@openprim/commerce-fulfillment'
import type { ShippingService } from '@openprim/commerce-fulfillment/shipping'
import type { VendorStatus } from '../types.js'

export interface SellerSettlementRule {
  currency: string
  holdSeconds: number
  withdrawalAnchor: 'paid' | 'confirmed'
  withdrawalDelaySeconds: number
  minimumPayoutMinor: bigint
}
export interface SellerTerms { id: string; vendorId: string; operationId: string; rules: SellerSettlementRule[]; createdAt: Date }
export interface SellerProfile {
  vendorId: string
  ownerUserId: string
  name: string
  status: VendorStatus
  origin: Address | null
  merchandiseFeeBasisPoints: number
  shippingFeeBasisPoints: number | null
  settlementPolicyRef: string | null
  services: ShippingService[]
  createdAt: Date
}
export interface SellerApplicationInput { operationId: string; name: string }
export interface SellerShippingInput { origin: Address; services: readonly Omit<ShippingService, 'vendorId'>[] }
export interface ConfigureSellerTermsInput {
  vendorId: string
  operationId: string
  merchandiseFeeBasisPoints: number
  shippingFeeBasisPoints: number
  rules: readonly SellerSettlementRule[]
}
export interface ReviewSellerInput { vendorId: string; operationId: string; action: 'approve' | 'suspend'; reason: string }
export interface SellerReview {
  id: string; vendorId: string; operationId: string; actorUserId: string
  action: 'approve' | 'suspend'; reason: string; status: VendorStatus; reviewedAt: Date
}
export interface SellerListInput { limit: number; cursor?: string | null }
export interface SellerPage { items: SellerProfile[]; nextCursor: string | null }
