import type { Address } from '@openprim/commerce-fulfillment'
import type { ShippingService } from '@openprim/commerce-fulfillment/shipping'
import type { VendorStatus } from '../types.js'

export interface VendorSettlementRule {
  currency: string
  holdSeconds: number
  withdrawalAnchor: 'paid' | 'confirmed'
  withdrawalDelaySeconds: number
  minimumPayoutMinor: bigint
}
export interface VendorTerms { id: string; vendorId: string; operationId: string; rules: VendorSettlementRule[]; createdAt: Date }
export interface VendorProfile {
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
export interface VendorApplicationInput { operationId: string; name: string }
export interface VendorShippingInput { origin: Address; services: readonly Omit<ShippingService, 'vendorId'>[] }
export interface ConfigureVendorTermsInput {
  vendorId: string
  operationId: string
  merchandiseFeeBasisPoints: number
  shippingFeeBasisPoints: number
  rules: readonly VendorSettlementRule[]
}
export interface ReviewVendorInput { vendorId: string; operationId: string; action: 'approve' | 'suspend'; reason: string }
export interface VendorReview {
  id: string; vendorId: string; operationId: string; actorUserId: string
  action: 'approve' | 'suspend'; reason: string; status: VendorStatus; reviewedAt: Date
}
export interface VendorListInput { limit: number; cursor?: string | null }
export interface VendorPage { items: VendorProfile[]; nextCursor: string | null }
