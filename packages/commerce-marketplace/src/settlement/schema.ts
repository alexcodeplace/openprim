import { sql } from 'drizzle-orm'
import { bigint, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import type { Address } from '@openprim/commerce-fulfillment'
import type { VendorStatus } from '../types.js'
import { vendor, marketplaceDbSchema, type MarketplaceDbSchema } from '../schema.js'
import { purchaseDbSchema, type PurchaseDbSchema } from '../purchase.js'
import { reviewedPayoutsDbSchema, type ReviewedPayoutsDbSchema } from '@openprim/affiliate/payouts'

export const sellerTerms = pgTable('seller_terms', {
  id: uuid('id').primaryKey().defaultRandom(), vendorId: uuid('vendor_id').notNull().references(() => vendor.id),
  operationId: text('operation_id').notNull(), requestHash: text('request_hash').notNull(), actorUserId: uuid('actor_user_id').notNull(),
  merchandiseFeeBasisPoints: integer('merchandise_fee_bps').notNull(), shippingFeeBasisPoints: integer('shipping_fee_bps').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
}, t => [
  uniqueIndex('seller_terms_operation_uq').on(t.vendorId, t.operationId), unique('seller_terms_owner_id_uq').on(t.vendorId, t.id),
  check('seller_terms_value_ck', sql`${t.operationId} ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' AND ${t.requestHash} ~ '^[a-f0-9]{64}$' AND ${t.merchandiseFeeBasisPoints} BETWEEN 0 AND 10000 AND ${t.shippingFeeBasisPoints} BETWEEN 0 AND 10000`),
])
export const sellerProfile = pgTable('seller_profile', {
  vendorId: uuid('vendor_id').primaryKey().references(() => vendor.id), applicationOperationId: text('application_operation_id'),
  applicationHash: text('application_hash'), origin: jsonb('origin').$type<Address>(), shippingFeeBasisPoints: integer('shipping_fee_bps'),
  activeTermsId: uuid('active_terms_id'), createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
}, t => [
  foreignKey({ name: 'seller_profile_terms_fk', columns: [t.vendorId, t.activeTermsId], foreignColumns: [sellerTerms.vendorId, sellerTerms.id] }),
  index('seller_profile_application_page_idx').on(t.createdAt, t.vendorId).where(sql`${t.applicationOperationId} IS NOT NULL`),
  check('seller_profile_application_ck', sql`(${t.applicationOperationId} IS NULL AND ${t.applicationHash} IS NULL) OR (${t.applicationOperationId} IS NOT NULL AND ${t.applicationHash} IS NOT NULL AND ${t.applicationOperationId} ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' AND ${t.applicationHash} ~ '^[a-f0-9]{64}$')`),
  check('seller_profile_terms_ck', sql`(${t.activeTermsId} IS NULL AND ${t.shippingFeeBasisPoints} IS NULL) OR (${t.activeTermsId} IS NOT NULL AND ${t.shippingFeeBasisPoints} BETWEEN 0 AND 10000 AND ${t.shippingFeeBasisPoints} IS NOT NULL)`),
])
export const sellerTermRule = pgTable('seller_term_rule', {
  termsId: uuid('terms_id').notNull().references(() => sellerTerms.id), currency: text('currency').notNull(),
  holdSeconds: integer('hold_seconds').notNull(), withdrawalAnchor: text('withdrawal_anchor').$type<'paid' | 'confirmed'>().notNull(),
  withdrawalDelaySeconds: integer('withdrawal_delay_seconds').notNull(), minimumPayoutMinor: bigint('minimum_payout_minor', { mode: 'bigint' }).notNull(),
}, t => [primaryKey({ columns: [t.termsId, t.currency] }),
  check('seller_rule_value_ck', sql`${t.currency} ~ '^[A-Z]{3}$' AND ${t.holdSeconds} BETWEEN 0 AND 315360000 AND ${t.withdrawalDelaySeconds} BETWEEN 0 AND 315360000 AND ${t.withdrawalAnchor} IN ('paid','confirmed') AND ${t.minimumPayoutMinor} > 0`),
])
export const sellerService = pgTable('seller_service', {
  vendorId: uuid('vendor_id').notNull().references(() => vendor.id), serviceId: text('service_id').notNull(),
  method: text('method').$type<'delivery' | 'pickup'>().notNull(), currency: text('currency').notNull(),
  priceMode: text('price_mode').$type<'inclusive' | 'exclusive'>().notNull(), amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
  freeThresholdMinor: bigint('free_threshold_minor', { mode: 'bigint' }), countries: text('countries').array().notNull(), pickupLocationId: text('pickup_location_id'),
}, t => [primaryKey({ columns: [t.vendorId, t.serviceId] }),
  check('seller_service_value_ck', sql`${t.serviceId} ~ '^[A-Za-z0-9_-]{1,128}$' AND ${t.currency} ~ '^[A-Z]{3}$' AND ${t.priceMode} IN ('inclusive','exclusive') AND ${t.amountMinor} >= 0 AND (${t.freeThresholdMinor} IS NULL OR ${t.freeThresholdMinor} >= 0) AND cardinality(${t.countries}) BETWEEN 1 AND 249 AND array_position(${t.countries}, NULL) IS NULL`),
  check('seller_service_method_ck', sql`(${t.method} = 'delivery' AND ${t.pickupLocationId} IS NULL) OR (${t.method} = 'pickup' AND ${t.pickupLocationId} IS NOT NULL AND ${t.pickupLocationId} ~ '^[A-Za-z0-9_-]{1,128}$')`),
])
export const sellerReview = pgTable('seller_review', {
  id: uuid('id').primaryKey().defaultRandom(), vendorId: uuid('vendor_id').notNull().references(() => vendor.id),
  operationId: text('operation_id').notNull(), requestHash: text('request_hash').notNull(), actorUserId: uuid('actor_user_id').notNull(),
  action: text('action').$type<'approve' | 'suspend'>().notNull(), reason: text('reason').notNull(), status: text('status').$type<VendorStatus>().notNull(),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true, precision: 3 }).notNull(),
}, t => [uniqueIndex('seller_review_operation_uq').on(t.vendorId, t.operationId),
  check('seller_review_value_ck', sql`${t.operationId} ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' AND ${t.requestHash} ~ '^[a-f0-9]{64}$' AND length(${t.reason}) BETWEEN 1 AND 500 AND ((${t.action} = 'approve' AND ${t.status} = 'approved') OR (${t.action} = 'suspend' AND ${t.status} = 'suspended'))`),
])
export const sellerAccountLink = pgTable('seller_account_link', {
  vendorId: uuid('vendor_id').notNull().references(() => vendor.id), currency: text('currency').notNull(), accountId: uuid('account_id').notNull(),
  ownerUserId: uuid('owner_user_id').notNull(), createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
}, t => [primaryKey({ columns: [t.vendorId, t.currency] }), uniqueIndex('seller_account_link_account_uq').on(t.accountId),
  check('seller_account_link_currency_ck', sql`${t.currency} ~ '^[A-Z]{3}$'`),
])
export const sellerEarning = pgTable('seller_earning', {
  id: uuid('id').primaryKey().defaultRandom(), purchaseId: uuid('purchase_id').notNull(), orderId: uuid('order_id').notNull(),
  buyerUserId: uuid('buyer_user_id').notNull(), vendorId: uuid('vendor_id').notNull().references(() => vendor.id),
  ownerUserId: uuid('owner_user_id').notNull(), accountId: uuid('account_id').notNull(), currency: text('currency').notNull(),
  settlementPolicyRef: uuid('settlement_policy_ref').notNull(), sourceHash: text('source_hash').notNull(),
  originalMinor: bigint('original_minor', { mode: 'bigint' }).notNull(), reversedMinor: bigint('reversed_minor', { mode: 'bigint' }).notNull().default(sql`0`),
  creditId: uuid('credit_id'), paidAt: timestamp('paid_at', { withTimezone: true, precision: 3 }).notNull(), paymentRef: text('payment_ref').notNull(),
  matureAt: timestamp('mature_at', { withTimezone: true, precision: 3 }).notNull(), confirmedAt: timestamp('confirmed_at', { withTimezone: true, precision: 3 }),
  confirmationRef: text('confirmation_ref'), withdrawableAt: timestamp('withdrawable_at', { withTimezone: true, precision: 3 }),
  authorizationRef: text('authorization_ref'), createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
}, t => [
  uniqueIndex('seller_earning_source_uq').on(t.purchaseId, t.vendorId), uniqueIndex('seller_earning_credit_uq').on(t.creditId).where(sql`${t.creditId} IS NOT NULL`),
  index('seller_earning_account_idx').on(t.accountId), index('seller_earning_vendor_page_idx').on(t.vendorId, t.createdAt, t.id),
  foreignKey({ name: 'seller_earning_terms_fk', columns: [t.vendorId, t.settlementPolicyRef], foreignColumns: [sellerTerms.vendorId, sellerTerms.id] }),
  check('seller_earning_amount_ck', sql`${t.originalMinor} >= 0 AND ${t.reversedMinor} BETWEEN 0 AND ${t.originalMinor} AND ((${t.originalMinor} = 0 AND ${t.creditId} IS NULL) OR (${t.originalMinor} > 0 AND ${t.creditId} IS NOT NULL))`),
  check('seller_earning_source_ck', sql`${t.currency} ~ '^[A-Z]{3}$' AND ${t.sourceHash} ~ '^[a-f0-9]{64}$' AND length(${t.paymentRef}) BETWEEN 1 AND 200 AND ${t.matureAt} >= ${t.paidAt}`),
  check('seller_earning_confirmation_ck', sql`(${t.confirmedAt} IS NULL AND ${t.confirmationRef} IS NULL) OR (${t.confirmedAt} IS NOT NULL AND ${t.confirmationRef} IS NOT NULL AND ${t.confirmedAt} >= ${t.paidAt})`),
  check('seller_earning_authorization_ck', sql`(${t.withdrawableAt} IS NULL AND ${t.authorizationRef} IS NULL) OR (${t.withdrawableAt} IS NOT NULL AND ${t.authorizationRef} IS NOT NULL AND ${t.withdrawableAt} >= ${t.matureAt} AND ${t.creditId} IS NOT NULL)`),
])
export const sellerEarningItem = pgTable('seller_earning_item', {
  earningId: uuid('earning_id').notNull().references(() => sellerEarning.id), itemId: text('item_id').notNull(),
  amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(), refundedMinor: bigint('refunded_minor', { mode: 'bigint' }).notNull().default(sql`0`),
}, t => [
  primaryKey({ columns: [t.earningId, t.itemId] }),
  check('seller_earning_item_ck', sql`length(${t.itemId}) BETWEEN 1 AND 128 AND ${t.amountMinor} >= 0 AND ${t.refundedMinor} BETWEEN 0 AND ${t.amountMinor}`),
])
export const sellerDestination = pgTable('seller_destination', {
  id: uuid('id').primaryKey().defaultRandom(), vendorId: uuid('vendor_id').notNull().references(() => vendor.id),
  operationId: text('operation_id').notNull(), requestHash: text('request_hash').notNull(), provider: text('provider').notNull(), currency: text('currency').notNull(),
  recipientKind: text('recipient_kind').$type<'email' | 'account'>().notNull(), recipientId: text('recipient_id').notNull(),
  verifiedOwnerUserId: uuid('verified_owner_user_id').notNull(), verificationRef: text('verification_ref').notNull(),
  verifiedAt: timestamp('verified_at', { withTimezone: true, precision: 3 }).notNull(), createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
}, t => [
  uniqueIndex('seller_destination_operation_uq').on(t.vendorId, t.operationId), unique('seller_destination_scope_uq').on(t.vendorId, t.currency, t.id),
  check('seller_destination_identity_ck', sql`${t.currency} ~ '^[A-Z]{3}$' AND ${t.provider} ~ '^[a-z][a-z0-9-]{1,39}$' AND ${t.requestHash} ~ '^[a-f0-9]{64}$' AND length(${t.operationId}) BETWEEN 1 AND 128 AND length(${t.verificationRef}) BETWEEN 1 AND 200`),
  check('seller_destination_recipient_ck', sql`${t.recipientKind} IN ('email','account') AND length(${t.recipientId}) BETWEEN 1 AND 254`),
])
export const sellerDestinationCurrent = pgTable('seller_destination_current', {
  vendorId: uuid('vendor_id').notNull(), currency: text('currency').notNull(), destinationId: uuid('destination_id').notNull(),
}, t => [
  primaryKey({ columns: [t.vendorId, t.currency] }),
  foreignKey({ name: 'seller_destination_current_fk', columns: [t.vendorId, t.currency, t.destinationId], foreignColumns: [sellerDestination.vendorId, sellerDestination.currency, sellerDestination.id] }),
])
export const sellerPayout = pgTable('seller_payout', {
  payoutId: uuid('payout_id').primaryKey(), vendorId: uuid('vendor_id').notNull().references(() => vendor.id),
  ownerUserId: uuid('owner_user_id').notNull(), accountId: uuid('account_id').notNull(), currency: text('currency').notNull(),
  operationId: text('operation_id').notNull(), requestHash: text('request_hash').notNull(),
  destinationId: uuid('destination_id').notNull(), settlementPolicyRef: uuid('settlement_policy_ref').notNull(),
  amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(), minimumMinor: bigint('minimum_minor', { mode: 'bigint' }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
}, t => [
  uniqueIndex('seller_payout_operation_uq').on(t.vendorId, t.operationId), index('seller_payout_vendor_page_idx').on(t.vendorId, t.createdAt, t.payoutId),
  foreignKey({ name: 'seller_payout_destination_fk', columns: [t.vendorId, t.currency, t.destinationId], foreignColumns: [sellerDestination.vendorId, sellerDestination.currency, sellerDestination.id] }),
  foreignKey({ name: 'seller_payout_terms_fk', columns: [t.vendorId, t.settlementPolicyRef], foreignColumns: [sellerTerms.vendorId, sellerTerms.id] }),
  check('seller_payout_value_ck', sql`${t.currency} ~ '^[A-Z]{3}$' AND ${t.requestHash} ~ '^[a-f0-9]{64}$' AND length(${t.operationId}) BETWEEN 1 AND 128 AND ${t.minimumMinor} > 0 AND ${t.amountMinor} >= ${t.minimumMinor}`),
])

export const settlementSchema = { sellerTerms, sellerProfile, sellerTermRule, sellerService, sellerReview, sellerAccountLink, sellerEarning, sellerEarningItem, sellerDestination, sellerDestinationCurrent, sellerPayout }
export type MarketplaceSettlementSchema = MarketplaceDbSchema & PurchaseDbSchema & ReviewedPayoutsDbSchema & typeof settlementSchema
export const marketplaceSettlementSchema: MarketplaceSettlementSchema = { ...marketplaceDbSchema, ...purchaseDbSchema, ...reviewedPayoutsDbSchema, ...settlementSchema }
