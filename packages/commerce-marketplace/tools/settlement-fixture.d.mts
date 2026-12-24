import type { TransactionalDatabase } from '@openprim/db'
import type { Actor } from '@openprim/util/actor'
// From the source, because this package isn't built yet when its types are checked.
import type { PurchaseComposition, PurchaseView, PurchaseAttributionFacts } from '../src/purchase.js'
import type { OrderFinanceRefund, OrderPaymentEvidence } from '@openprim/commerce-orders/finance'
import type { Address } from '@openprim/commerce-fulfillment'
import type { MarketplaceSettlementSchema, VendorTerms, VendorSettlementRule, ConfigureVendorTermsInput } from '@openprim/commerce-marketplace/settlement'

type Database<S extends MarketplaceSettlementSchema> = TransactionalDatabase<S>
export const ADMIN: string
export const admin: Actor
export const origin: Address
export const attribution: PurchaseAttributionFacts
export interface FixtureListing { actor: Actor; vendorId: string; version: VendorTerms; productId: string; variantId: string }
export interface FixturePurchase<S extends MarketplaceSettlementSchema = MarketplaceSettlementSchema> {
  config: PurchaseComposition<S>
  buyer: Actor
  purchase: PurchaseView
  listings: FixtureListing[]
  evidence?: OrderPaymentEvidence
}
export function composition<S extends MarketplaceSettlementSchema = MarketplaceSettlementSchema>(): PurchaseComposition<S>
export function setup<S extends MarketplaceSettlementSchema>(db: Database<S>): Promise<void>
export function reset<S extends MarketplaceSettlementSchema>(db: Database<S>): Promise<void>
export function customer<S extends MarketplaceSettlementSchema>(db: Database<S>): Promise<Actor>
export function terms(vendorId: string, operationId?: string, override?: Partial<VendorSettlementRule>): ConfigureVendorTermsInput
export function listing<S extends MarketplaceSettlementSchema>(db: Database<S>, ruleOverride?: Partial<VendorSettlementRule>): Promise<FixtureListing>
export function prepare<S extends MarketplaceSettlementSchema>(db: Database<S>, listings: FixtureListing[], buyer?: Actor, config?: PurchaseComposition<S>): Promise<FixturePurchase<S>>
export function pay<S extends MarketplaceSettlementSchema>(db: Database<S>, context: FixturePurchase<S>): Promise<FixturePurchase<S>>
export function confirm<S extends MarketplaceSettlementSchema>(db: Database<S>, context: FixturePurchase<S>, sellerIds?: string[]): Promise<void>
export function refund<S extends MarketplaceSettlementSchema>(db: Database<S>, context: FixturePurchase<S>, vendorId: string, operationId?: string, partialAmount?: bigint): Promise<OrderFinanceRefund>
