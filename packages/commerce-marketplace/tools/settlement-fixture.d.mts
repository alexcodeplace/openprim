import type { TransactionalDatabase } from '@openprim/db'
import type { PurchaseComposition, PurchaseView, PurchaseAttributionFacts } from '@openprim/commerce-marketplace/purchase'
import type { OrderFinanceRefund, OrderPaymentEvidence } from '@openprim/commerce-orders/finance'
import type { Address } from '@openprim/commerce-fulfillment'
import type { MarketplaceSettlementSchema, SellerTerms, SellerSettlementRule, ConfigureSellerTermsInput } from '@openprim/commerce-marketplace/settlement'

type Database<S extends MarketplaceSettlementSchema> = TransactionalDatabase<S>
export const ADMIN: string
export const admin: { userId: string; isAdmin: true }
export const origin: Address
export const attribution: PurchaseAttributionFacts
export interface FixtureListing { actor: { userId: string }; vendorId: string; version: SellerTerms; productId: string; variantId: string }
export interface FixturePurchase<S extends MarketplaceSettlementSchema = MarketplaceSettlementSchema> {
  config: PurchaseComposition<S>
  buyer: { userId: string }
  purchase: PurchaseView
  listings: FixtureListing[]
  evidence?: OrderPaymentEvidence
}
export function composition<S extends MarketplaceSettlementSchema = MarketplaceSettlementSchema>(): PurchaseComposition<S>
export function setup<S extends MarketplaceSettlementSchema>(db: Database<S>): Promise<void>
export function reset<S extends MarketplaceSettlementSchema>(db: Database<S>): Promise<void>
export function customer<S extends MarketplaceSettlementSchema>(db: Database<S>): Promise<{ userId: string }>
export function terms(vendorId: string, operationId?: string, override?: Partial<SellerSettlementRule>): ConfigureSellerTermsInput
export function listing<S extends MarketplaceSettlementSchema>(db: Database<S>, ruleOverride?: Partial<SellerSettlementRule>): Promise<FixtureListing>
export function prepare<S extends MarketplaceSettlementSchema>(db: Database<S>, listings: FixtureListing[], buyer?: { userId: string }, config?: PurchaseComposition<S>): Promise<FixturePurchase<S>>
export function pay<S extends MarketplaceSettlementSchema>(db: Database<S>, context: FixturePurchase<S>): Promise<FixturePurchase<S>>
export function confirm<S extends MarketplaceSettlementSchema>(db: Database<S>, context: FixturePurchase<S>, sellerIds?: string[]): Promise<void>
export function refund<S extends MarketplaceSettlementSchema>(db: Database<S>, context: FixturePurchase<S>, vendorId: string, operationId?: string, partialAmount?: bigint): Promise<OrderFinanceRefund>
