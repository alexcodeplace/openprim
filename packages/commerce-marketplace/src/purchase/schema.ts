import { sql } from 'drizzle-orm'
import { bigint, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { catalogSchema, type CatalogSchema } from '@openprim/commerce-catalog'
import { inventorySchema, type InventorySchema } from '@openprim/commerce-inventory'
import { orderFinanceSchema, type OrderFinanceSchema } from '@openprim/commerce-orders/finance'
import { order, type PriceMode } from '@openprim/commerce-orders'
import { welcomeDbSchema, type WelcomeDbSchema } from '@openprim/affiliate/welcome'
import type { ProgramRewardPolicy } from '@openprim/affiliate/conversions'
import { manualFulfillmentDbSchema, type ManualFulfillmentDbSchema } from '@openprim/commerce-fulfillment/manual'
import type { Address } from '@openprim/commerce-fulfillment'
import { outboxSchema } from '@openprim/jobs/outbox'
import type { PurchaseMarket, PurchaseState } from './types.js'

export const purchaseSession = pgTable('purchase_session', {
  id: uuid('id').primaryKey().defaultRandom(), buyerUserId: uuid('buyer_user_id').notNull(), operationId: text('operation_id').notNull(),
  requestHash: text('request_hash').notNull(), promiseHash: text('promise_hash'),
  orderId: uuid('order_id').references(() => order.id),
  market: text('market').notNull(), marketVersion: text('market_version').notNull(),
  marketConfig: jsonb('market_config').$type<PurchaseMarket>().notNull(),
  currency: text('currency').notNull(), priceMode: text('price_mode').$type<PriceMode>().notNull(),
  provider: text('provider').notNull(), providerRef: text('provider_ref'),
  promotionReservationId: uuid('promotion_reservation_id'),
  state: text('state').$type<PurchaseState | 'preparing'>().notNull().default('preparing'),
  cancellationSource: text('cancellation_source').$type<'ready' | 'provider' | 'account'>(), cancellationCode: text('cancellation_code'),
  expiresAt: timestamp('expires_at', { withTimezone: true, precision: 3 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull(),
  committedAt: timestamp('committed_at', { withTimezone: true, precision: 3 }),
  paidAt: timestamp('paid_at', { withTimezone: true, precision: 3 }),
}, t => [
  uniqueIndex('purchase_session_operation_uq').on(t.buyerUserId, t.operationId),
  uniqueIndex('purchase_session_order_uq').on(t.orderId).where(sql`${t.orderId} IS NOT NULL`),
  uniqueIndex('purchase_session_promotion_uq').on(t.promotionReservationId).where(sql`${t.promotionReservationId} IS NOT NULL`),
  index('purchase_session_buyer_page_idx').on(t.buyerUserId, t.createdAt, t.id),
  index('purchase_session_work_idx').on(t.createdAt, t.id).where(sql`${t.state} IN ('ready','committed','unknown')`),
  check('purchase_session_identity_ck', sql`${t.operationId} ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' AND ${t.requestHash} ~ '^[a-f0-9]{64}$' AND ${t.currency} ~ '^[A-Z]{3}$' AND ${t.priceMode} IN ('inclusive','exclusive')`),
  check('purchase_session_promise_ck', sql`(${t.state} = 'preparing' AND ${t.promiseHash} IS NULL) OR (${t.state} <> 'preparing' AND ${t.orderId} IS NOT NULL AND ${t.promiseHash} IS NOT NULL AND ${t.promiseHash} ~ '^[a-f0-9]{64}$')`),
  check('purchase_session_state_ck', sql`${t.state} IN ('preparing','ready','committed','unknown','paid','cancelled') AND ((${t.state} = 'paid' AND ${t.paidAt} IS NOT NULL) OR (${t.state} <> 'paid' AND ${t.paidAt} IS NULL)) AND (${t.state} NOT IN ('committed','unknown','paid') OR ${t.committedAt} IS NOT NULL)`),
  check('purchase_session_cancel_ck', sql`(${t.state} = 'cancelled' AND ${t.cancellationSource} IS NOT NULL AND ${t.cancellationSource} IN ('ready','provider','account') AND ${t.cancellationCode} IS NOT NULL) OR (${t.state} <> 'cancelled' AND ${t.cancellationSource} IS NULL AND ${t.cancellationCode} IS NULL)`),
  check('purchase_session_clock_ck', sql`${t.expiresAt} > ${t.createdAt} AND (${t.committedAt} IS NULL OR ${t.committedAt} >= ${t.createdAt}) AND (${t.paidAt} IS NULL OR ${t.paidAt} >= ${t.committedAt})`),
])
export const purchaseLine = pgTable('purchase_line', {
  purchaseId: uuid('purchase_id').notNull().references(() => purchaseSession.id), variantId: uuid('variant_id').notNull(), position: integer('position').notNull(),
  productId: uuid('product_id').notNull(), vendorId: uuid('vendor_id').notNull(), vendorOwnerUserId: uuid('vendor_owner_user_id').notNull(),
  settlementPolicyRef: uuid('settlement_policy_ref'),
  title: text('title').notNull(), sku: text('sku').notNull(), quantity: integer('quantity').notNull(),
  unitAmountMinor: bigint('unit_amount_minor', { mode: 'bigint' }).notNull(), priceMode: text('price_mode').$type<PriceMode>().notNull(),
  feeBasisPoints: integer('fee_basis_points').notNull(), categoryIds: text('category_ids').array().notNull(), tags: text('tags').array().notNull(),
  orderLineId: uuid('order_line_id'), stockReservationId: uuid('stock_reservation_id'),
}, t => [
  primaryKey({ columns: [t.purchaseId, t.variantId] }),
  uniqueIndex('purchase_line_position_uq').on(t.purchaseId, t.position),
  uniqueIndex('purchase_line_order_line_uq').on(t.orderLineId).where(sql`${t.orderLineId} IS NOT NULL`),
  uniqueIndex('purchase_line_stock_uq').on(t.stockReservationId).where(sql`${t.stockReservationId} IS NOT NULL`),
  check('purchase_line_value_ck', sql`${t.quantity} > 0 AND ${t.position} BETWEEN 0 AND 63 AND ${t.unitAmountMinor} >= 0 AND ${t.feeBasisPoints} BETWEEN 0 AND 10000 AND ${t.priceMode} IN ('inclusive','exclusive') AND cardinality(${t.categoryIds}) <= 256 AND cardinality(${t.tags}) <= 256`),
])
export const purchaseDelivery = pgTable('purchase_delivery', {
  purchaseId: uuid('purchase_id').notNull().references(() => purchaseSession.id), vendorId: uuid('vendor_id').notNull(), position: integer('position').notNull(),
  serviceId: text('service_id').notNull(), method: text('method').$type<'delivery' | 'pickup'>().notNull(),
  address: jsonb('address').$type<Address>().notNull(), origin: jsonb('origin').$type<Address>().notNull(),
  serviceAmountMinor: bigint('service_amount_minor', { mode: 'bigint' }).notNull(),
  freeThresholdMinor: bigint('free_threshold_minor', { mode: 'bigint' }),
  selectedAmountMinor: bigint('selected_amount_minor', { mode: 'bigint' }).notNull(),
  qualifyingSubtotalMinor: bigint('qualifying_subtotal_minor', { mode: 'bigint' }).notNull(),
  priceMode: text('price_mode').$type<PriceMode>().notNull(), countries: text('countries').array().notNull(),
  feeBasisPoints: integer('fee_basis_points').notNull(), pickupLocationId: text('pickup_location_id'), shipmentId: uuid('shipment_id'),
}, t => [
  primaryKey({ columns: [t.purchaseId, t.vendorId] }),
  uniqueIndex('purchase_delivery_position_uq').on(t.purchaseId, t.position),
  uniqueIndex('purchase_delivery_shipment_uq').on(t.shipmentId).where(sql`${t.shipmentId} IS NOT NULL`),
  check('purchase_delivery_value_ck', sql`${t.position} BETWEEN 0 AND 63 AND ${t.serviceAmountMinor} >= 0 AND (${t.freeThresholdMinor} IS NULL OR ${t.freeThresholdMinor} >= 0) AND ${t.selectedAmountMinor} >= 0 AND ${t.qualifyingSubtotalMinor} >= 0 AND ${t.feeBasisPoints} BETWEEN 0 AND 10000 AND ${t.priceMode} IN ('inclusive','exclusive') AND cardinality(${t.countries}) BETWEEN 1 AND 249`),
  check('purchase_delivery_method_ck', sql`(${t.method} = 'delivery' AND ${t.pickupLocationId} IS NULL) OR (${t.method} = 'pickup' AND ${t.pickupLocationId} IS NOT NULL)`),
])
export const purchaseProgram = pgTable('purchase_program', {
  purchaseId: uuid('purchase_id').notNull().references(() => purchaseSession.id), programKey: text('program_key').notNull(), position: integer('position').notNull(),
  source: text('source').$type<'receipt' | 'signup'>().notNull(), policy: jsonb('policy').$type<ProgramRewardPolicy>().notNull(),
  budgetBasisPoints: integer('budget_basis_points').notNull(), conversionId: uuid('conversion_id'),
}, t => [
  primaryKey({ columns: [t.purchaseId, t.programKey] }),
  uniqueIndex('purchase_program_position_uq').on(t.purchaseId, t.position),
  uniqueIndex('purchase_program_conversion_uq').on(t.conversionId).where(sql`${t.conversionId} IS NOT NULL`),
  check('purchase_program_value_ck', sql`${t.position} BETWEEN 0 AND 31 AND ${t.budgetBasisPoints} BETWEEN 0 AND 10000 AND ${t.source} IN ('receipt','signup') AND ${t.programKey} ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$'`),
])
export const purchaseProgramBudget = pgTable('purchase_program_budget', {
  purchaseId: uuid('purchase_id').notNull(), programKey: text('program_key').notNull(), variantId: uuid('variant_id').notNull(),
  amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
}, t => [
  primaryKey({ columns: [t.purchaseId, t.programKey, t.variantId] }),
  foreignKey({ name: 'purchase_budget_program_fk', columns: [t.purchaseId, t.programKey], foreignColumns: [purchaseProgram.purchaseId, purchaseProgram.programKey] }),
  foreignKey({ name: 'purchase_budget_line_fk', columns: [t.purchaseId, t.variantId], foreignColumns: [purchaseLine.purchaseId, purchaseLine.variantId] }),
  check('purchase_budget_amount_ck', sql`${t.amountMinor} >= 0`),
])
export const purchaseSchema = { purchaseSession, purchaseLine, purchaseDelivery, purchaseProgram, purchaseProgramBudget }
export type PurchaseDbSchema = CatalogSchema & InventorySchema & OrderFinanceSchema & WelcomeDbSchema & ManualFulfillmentDbSchema & typeof outboxSchema & typeof purchaseSchema
export const purchaseDbSchema: PurchaseDbSchema = { ...catalogSchema, ...inventorySchema, ...orderFinanceSchema, ...welcomeDbSchema, ...manualFulfillmentDbSchema, ...outboxSchema, ...purchaseSchema }
