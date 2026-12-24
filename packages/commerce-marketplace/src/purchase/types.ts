import type { PostgresTransaction } from '@openprim/db'
import type { ChargeRequest, PaymentProvider } from '@openprim/billing'
import type { Order, PriceMode } from '@openprim/commerce-orders'
import type { OrderPaymentEvidence } from '@openprim/commerce-orders/finance'
import type { PromoFunder } from '@openprim/commerce-promotions'
import type { Address } from '@openprim/commerce-fulfillment'
import type { ShippingService } from '@openprim/commerce-fulfillment/shipping'
import type { ManualShipmentCommand } from '../manual.js'
import type { CommissionPolicy } from '@openprim/affiliate'
import type { AdapterConfig } from '@openprim/affiliate/fraud'
import type { ProgramConversion, ProgramConversionView, ProgramFraudHostStore, ProgramRewardPolicy } from '../conversions.js'
import type { TaxRateEvidence } from '@openprim/tax/line-pricing'
import type { PurchaseDbSchema } from './schema.js'

export interface CheckoutCustomerFacts { userId: string; status: 'active' | 'suspended' | 'closed'; isMember: boolean }
/** SQL-only adapter over the authenticated customer's real record; locks before returning facts. */
export interface CheckoutCustomerReader<S extends PurchaseDbSchema> {
  lockCustomer(tx: PostgresTransaction<S>, userId: string): Promise<CheckoutCustomerFacts | null>
}
export interface CheckoutVendorFacts {
  vendorId: string
  ownerUserId: string
  status: 'pending' | 'approved' | 'suspended'
  merchandiseFeeBasisPoints: number
  shippingFeeBasisPoints: number
  origin: Address
  shippingOriginCountry: string
  settlementPolicyRef?: string
  services: ShippingService[]
}
/** Locks requested sellers in stable ID order and returns original raw configuration, not a pricing verdict. */
export interface CheckoutVendorReader<S extends PurchaseDbSchema> {
  lockVendors(tx: PostgresTransaction<S>, vendorIds: readonly string[]): Promise<CheckoutVendorFacts[]>
}
export interface CheckoutTaxRequest {
  currency: string
  destinationCountry: string
  vendorCountry: string
  vendorId: string
  productId: string | null
  kind: 'merchandise' | 'shipping'
  unitAmountMinor: bigint
  quantity: number
  priceMode: PriceMode
  discountMinor: bigint
  discountFunder: PromoFunder | null
}
export interface CheckoutTaxPolicy<S extends PurchaseDbSchema> {
  resolve(tx: PostgresTransaction<S>, input: CheckoutTaxRequest): Promise<{ rate: TaxRateEvidence; collector: 'platform' | 'vendor' }>
}
export interface PurchaseMarket {
  key: string
  version: string
  currency: string
  priceMode: PriceMode
  destinationCountries: readonly string[]
  holdSeconds: number
  provider: string
  creditPurposes: readonly string[]
  programKeys: readonly string[]
}
export interface PurchaseRewardProgram {
  programKey: string
  source: 'receipt' | 'signup'
  budgetBasisPoints: number
  policy: ProgramRewardPolicy
}
export interface PurchaseComposition<S extends PurchaseDbSchema> {
  customers: CheckoutCustomerReader<S>
  vendors: CheckoutVendorReader<S>
  tax: CheckoutTaxPolicy<S>
  markets: readonly PurchaseMarket[]
  programs: readonly PurchaseRewardProgram[]
  commission: CommissionPolicy
  /** Your payment providers. The one of the market says before the order is made when it can never take the amount. */
  payments?: readonly Pick<PaymentProvider, 'provider' | 'checkAmount'>[]
  /** For the fraud checks of `programs`. Without programs you need neither of the two. */
  fraudHost?(tx: PostgresTransaction<S>): ProgramFraudHostStore
  fraudConfig?: Record<string, AdapterConfig>
}
export interface PreparePurchaseInput {
  operationId: string
  market: string
  lines: readonly { variantId: string; quantity: number }[]
  destinationCountry: string
  address: Address | null
  deliveries: readonly { vendorId: string; serviceId: string }[]
  promotion: { code: string; vendorId: string | null } | null
  credit: { accountId: string; amountMinor: bigint } | null
}
/** Captured by authenticated visitor middleware, separate from arbitrary purchase JSON. */
export interface PurchaseAttributionFacts { visitorRef: string; receipts: readonly { programKey: string; receiptId: string }[] }
export type PurchaseState = 'ready' | 'committed' | 'unknown' | 'paid' | 'cancelled'
export interface PurchaseLineView {
  variantId: string; productId: string; vendorId: string; title: string; sku: string
  quantity: number; unitAmountMinor: bigint; priceMode: PriceMode; orderLineId: string
}
export interface PurchaseShipmentView { vendorId: string; shipmentId: string; serviceId: string; method: 'delivery' | 'pickup' }
export interface PurchaseView {
  id: string
  orderId: string
  market: string
  marketVersion: string
  buyerUserId: string
  state: PurchaseState
  currency: string
  totalMinor: bigint
  creditMinor: bigint
  externalMinor: bigint
  expiresAt: Date
  createdAt: Date
  paidAt: Date | null
  providerRef: string | null
  order: Order
  lines: PurchaseLineView[]
  shipments: PurchaseShipmentView[]
}
export interface PurchaseChargeDispatch { purchaseId: string; orderId: string; provider: string | null; request: ChargeRequest | null }
export type PurchaseOutcome =
  | { kind: 'paid'; evidence: OrderPaymentEvidence }
  /** `providerRef` is the reference that `paid` will have. PayPal names it when it takes the money: record `unknown` until then. */
  | { kind: 'pending'; provider: string; providerRef: string; amountMinor: bigint; currency: string }
  | { kind: 'unknown' }
  | { kind: 'cancelled'; source: 'provider'; provider: string; code: string }
  | { kind: 'cancelled'; source: 'account'; code: string }
export interface PurchaseCursor { createdAt: Date; id: string }
export interface PurchaseListInput { limit: number; cursor?: PurchaseCursor }
export interface PurchasePage { items: PurchaseView[]; nextCursor: PurchaseCursor | null }
export interface PurchaseWorkPage { items: { purchaseId: string; orderId: string; state: PurchaseState }[]; nextCursor: PurchaseCursor | null }
export type PurchaseChange = { kind: 'paid' } | { kind: 'refund'; refundId: string } | { kind: 'shipment'; shipmentId: string; operationId: string }
export interface PurchaseChangedEvent { purchaseId: string; orderId: string; event: PurchaseChange }
export interface PurchaseProgramResults { purchaseId: string; conversions: ProgramConversion[] }
/** What `getPurchaseProgramResults` shows: everything to an administrator, and to the buyer how each reward stands. */
export interface PurchaseProgramResultsView { purchaseId: string; conversions: ProgramConversionView[] }
export interface AdvancePurchaseShipmentInput { purchaseId: string; shipmentId: string; operationId: string; command: ManualShipmentCommand }

/** Service-owned original seller obligation, independent of the mutable current vendor profile. */
export interface PurchaseSellerComponent { itemId: string; amountMinor: bigint; refundedMinor: bigint }
export interface PurchaseSellerFacts {
  vendorId: string
  ownerUserId: string
  settlementPolicyRef: string | null
  shipmentId: string | null
  confirmedAt: Date | null
  confirmationRef: string | null
  components: PurchaseSellerComponent[]
}
export interface PurchaseSettlementFacts {
  purchaseId: string
  orderId: string
  buyerUserId: string
  currency: string
  state: PurchaseState
  paidAt: Date | null
  paymentRef: string | null
  sellers: PurchaseSellerFacts[]
}
