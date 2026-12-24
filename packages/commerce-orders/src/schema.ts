import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import type { OrderStatus, PriceMode, ProductKind } from './types.js'

export const order = pgTable(
  'order',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    buyerUserId: uuid('buyer_user_id'),
    buyerGuestEmail: text('buyer_guest_email'),
    status: text('status').$type<OrderStatus>().notNull().default('pending'),
    financeManaged: boolean('finance_managed').notNull().default(false),
    currency: text('currency').notNull(),
    priceMode: text('price_mode').$type<PriceMode>().notNull(),
    subtotal: bigint('subtotal', { mode: 'bigint' }).notNull(),
    shipping: bigint('shipping', { mode: 'bigint' }).notNull().default(sql`0`),
    tax: bigint('tax', { mode: 'bigint' }).notNull(),
    discount: bigint('discount', { mode: 'bigint' }).notNull(),
    total: bigint('total', { mode: 'bigint' }).notNull(),
    chargeRef: text('charge_ref'),
    failureReason: text('failure_reason'),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    shippingTaxMinor: bigint('shipping_tax_minor', { mode: 'bigint' }),
    shippingTaxEvidence: jsonb('shipping_tax_evidence').$type<object>(),
    taxRef: text('tax_ref'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('order_shipping_chk', sql`${t.shipping} >= 0`),
    check('order_buyer_chk', sql`num_nonnulls(${t.buyerUserId}, ${t.buyerGuestEmail}) = 1`),
    uniqueIndex('uq_order_idempotency_key').on(t.idempotencyKey),
    index('ix_order_buyer').on(t.buyerUserId, t.createdAt, t.id),
    index('ix_order_created').on(t.createdAt, t.id),
  ],
)

export const orderLine = pgTable('order_line', {
  id: uuid('id').primaryKey().defaultRandom(),
  orderId: uuid('order_id').notNull(),
  variantId: uuid('variant_id').notNull(),
  kind: text('kind').$type<ProductKind>().notNull(),
  qty: integer('qty').notNull(),
  unitPrice: bigint('unit_price', { mode: 'bigint' }).notNull(),
  lineTotal: bigint('line_total', { mode: 'bigint' }).notNull(),
  vendorId: text('vendor_id'),
  title: text('title'),
  /** What the buyer paid for the line: discount off, tax in. */
  paidMinor: bigint('paid_minor', { mode: 'bigint' }),
  taxMinor: bigint('tax_minor', { mode: 'bigint' }),
  taxEvidence: jsonb('tax_evidence').$type<object>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('ix_order_line_order').on(t.orderId)])

export const vendorSplit = pgTable('vendor_split', {
  id: uuid('id').primaryKey().defaultRandom(),
  orderId: uuid('order_id').notNull(),
  vendorId: text('vendor_id'),
  amount: bigint('amount', { mode: 'bigint' }).notNull(),
  funder: text('funder').$type<'platform' | 'vendor'>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const orderStep = pgTable(
  'order_step',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id').notNull(),
    stepId: text('step_id').notNull(),
    result: jsonb('result').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('uq_order_step').on(t.orderId, t.stepId)],
)

export const refundIntent = pgTable(
  'refund_intent',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id').notNull(),
    seq: integer('seq').notNull(),
    amount: bigint('amount', { mode: 'bigint' }).notNull(),
    status: text('status').$type<'pending' | 'executed' | 'failed'>().notNull().default('pending'),
    financeManaged: boolean('finance_managed').notNull().default(false),
    refundKey: text('refund_key').notNull(),
    providerRef: text('provider_ref'),
    /** What was refunded per order line, amounts in minor units. Null for a refund claimed without lines or before this column existed. */
    lines: jsonb('lines').$type<Record<string, { qty: number; amount: string }>>(),
    operationId: text('operation_id'),
    /** The refund key of the provider's result; it can differ from the key that was sent. */
    resultKey: text('result_key'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_refund_intent_seq').on(t.orderId, t.seq),
    uniqueIndex('uq_refund_intent_operation').on(t.orderId, t.operationId),
    index('ix_refund_intent_order').on(t.orderId).where(sql`${t.status} IN ('pending', 'executed')`),
    check('refund_intent_amount_chk', sql`${t.amount} > 0`),
  ],
)

export const ordersSchema = {
  order,
  orderLine,
  vendorSplit,
  orderStep,
  refundIntent,
}

export type OrdersSchema = typeof ordersSchema
