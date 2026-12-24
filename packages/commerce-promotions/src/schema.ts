import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import type { PromoEligibility, PromoFunder, PromoKind, PromoScope } from './types.js'

export const promo = pgTable('promo', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull(),
  operationId: text('operation_id'),
  creationHash: text('creation_hash'),
  sealedAt: timestamp('sealed_at', { withTimezone: true, precision: 3 }),
  kind: text('kind').$type<PromoKind>().notNull(),
  valueBps: integer('value_bps'),
  valueAmount: bigint('value_amount', { mode: 'bigint' }),
  currency: text('currency'),
  maxDiscountAmount: bigint('max_discount_amount', { mode: 'bigint' }),
  bogoBuyQty: integer('bogo_buy_qty'),
  bogoGetQty: integer('bogo_get_qty'),
  scope: jsonb('scope').$type<PromoScope>().notNull(),
  eligibility: jsonb('eligibility').$type<PromoEligibility>().notNull(),
  funder: text('funder').$type<PromoFunder>().notNull(),
  maxUses: integer('max_uses'),
  perUserCap: integer('per_user_cap'),
  uses: integer('uses').notNull().default(0),
  startsAt: timestamp('starts_at', { withTimezone: true }),
  endsAt: timestamp('ends_at', { withTimezone: true }),
  minOrderAmount: bigint('min_order_amount', { mode: 'bigint' }),
  maxOrderAmount: bigint('max_order_amount', { mode: 'bigint' }),
  active: boolean('active').notNull().default(true),
  vendorId: text('vendor_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  uniqueIndex('uq_promo_code_platform').on(table.code).where(sql`${table.vendorId} IS NULL`),
  uniqueIndex('uq_promo_code_vendor').on(table.code, table.vendorId).where(sql`${table.vendorId} IS NOT NULL`),
  uniqueIndex('promo_operation_platform_uq').on(table.operationId).where(sql`${table.vendorId} IS NULL AND ${table.operationId} IS NOT NULL`),
  uniqueIndex('promo_operation_vendor_uq').on(table.vendorId, table.operationId).where(sql`${table.vendorId} IS NOT NULL AND ${table.operationId} IS NOT NULL`),
  index('promo_management_page_idx').on(table.vendorId, table.createdAt, table.id),
  check('promo_lifecycle_identity_check', sql`(${table.operationId} IS NULL AND ${table.creationHash} IS NULL) OR (${table.operationId} IS NOT NULL AND ${table.creationHash} IS NOT NULL AND ${table.operationId} ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' AND ${table.creationHash} ~ '^[0-9a-f]{64}$')`),
])

export const promoUserUsage = pgTable(
  'promo_user_usage',
  {
    promoId: uuid('promo_id').notNull(),
    userId: text('user_id').notNull(),
    uses: integer('uses').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.promoId, t.userId] })],
)

/** The buyers that a promotion with `allowlistOnly` is for. */
export const promoRecipient = pgTable('promo_recipient', {
  promoId: uuid('promo_id').notNull().references(() => promo.id),
  userId: text('user_id').notNull(),
}, table => [
  primaryKey({ columns: [table.promoId, table.userId] }),
  check('promo_recipient_user_check', sql`length(${table.userId}) BETWEEN 1 AND 200`),
])

/** One use of a promotion, by one checkout. `released` was given back, and any other state counts. */
export const promoReservation = pgTable('promo_reservation', {
  id: uuid('id').primaryKey().defaultRandom(),
  promoId: uuid('promo_id').notNull().references(() => promo.id),
  checkoutId: text('checkout_id').notNull(),
  userId: text('user_id'),
  vendorId: text('vendor_id'),
  codeSnapshot: text('code_snapshot').notNull(),
  requestHash: text('request_hash').notNull(),
  holdSeconds: integer('hold_seconds').notNull(),
  currency: text('currency').notNull(),
  funder: text('funder').$type<PromoFunder>().notNull(),
  amount: bigint('amount', { mode: 'bigint' }).notNull(),
  chargedUser: boolean('charged_user').notNull(),
  state: text('state').$type<'reserved' | 'committed' | 'consumed' | 'released'>().notNull().default('reserved'),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true, precision: 3 }).notNull(),
}, table => [
  uniqueIndex('promo_reservation_checkout_uq').on(table.checkoutId),
  index('promo_reservation_promo_idx').on(table.promoId),
  index('promo_reservation_expiry_idx').on(table.expiresAt, table.id).where(sql`${table.state} = 'reserved'`),
  check('promo_reservation_checkout_check', sql`${table.checkoutId} ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' AND ${table.requestHash} ~ '^[0-9a-f]{64}$'`),
  check('promo_reservation_amount_check', sql`${table.amount} > 0 AND ${table.currency} ~ '^[A-Z]{3}$'`),
  check('promo_reservation_state_check', sql`${table.state} IN ('reserved','committed','consumed','released')`),
  check('promo_reservation_hold_check', sql`${table.holdSeconds} BETWEEN 1 AND 86400 AND ${table.expiresAt} > ${table.createdAt}`),
  check('promo_reservation_user_check', sql`NOT ${table.chargedUser} OR ${table.userId} IS NOT NULL`),
])

export const promoReservationLine = pgTable('promo_reservation_line', {
  reservationId: uuid('reservation_id').notNull().references(() => promoReservation.id),
  lineId: text('line_id').notNull(),
  position: integer('position').notNull(),
  amount: bigint('amount', { mode: 'bigint' }).notNull(),
}, table => [
  primaryKey({ columns: [table.reservationId, table.lineId] }),
  uniqueIndex('promo_reservation_line_position_uq').on(table.reservationId, table.position),
  check('promo_reservation_line_value_check', sql`${table.amount} >= 0 AND ${table.position} BETWEEN 0 AND 255 AND length(${table.lineId}) BETWEEN 1 AND 128`),
])

export const promotionsSchema = { promo, promoUserUsage, promoRecipient, promoReservation, promoReservationLine }

export type PromotionsSchema = typeof promotionsSchema
