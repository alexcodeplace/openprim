import { sql } from 'drizzle-orm'
import { ordersSchema } from '@openprim/commerce-orders'
import { check, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'

export const checkoutSession = pgTable('checkout_session', {
  orderId: uuid('order_id').primaryKey(),
  clientSecret: text('client_secret').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

/** Identity and order binding commit atomically with the original charge claim. */
export const checkoutRequest = pgTable('checkout_request', {
  idempotencyKey: text('idempotency_key').primaryKey(),
  buyerUserId: uuid('buyer_user_id').notNull(),
  requestHash: text('request_hash').notNull(),
  /** Empty for a request that had to wait for the first order of its cart, or got that one. */
  orderId: uuid('order_id'),
  /** What the buyer typed, when the order used a promo code. */
  promoCode: text('promo_code'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  uniqueIndex('checkout_request_order_uq').on(table.orderId),
  check('checkout_request_hash_chk', sql`${table.requestHash} ~ '^[0-9a-f]{64}$'`),
])

/** The order that a cart is being paid with. Only `onePerCart` uses it, and the next order of the cart replaces the row. */
export const checkoutCart = pgTable('checkout_cart', {
  buyerUserId: uuid('buyer_user_id').notNull(),
  cartId: text('cart_id').notNull(),
  orderId: uuid('order_id').notNull(),
  /** What the provider calls the payment. Empty until it answered. */
  providerRef: text('provider_ref'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  primaryKey({ name: 'checkout_cart_pk', columns: [table.buyerUserId, table.cartId] }),
  uniqueIndex('checkout_cart_order_uq').on(table.orderId),
])

export const checkoutSchema = {
  checkoutSession,
  checkoutRequest,
  checkoutCart,
}

export type CheckoutSchema = typeof checkoutSchema

export const checkoutDbSchema = { ...checkoutSchema, ...ordersSchema }

export type CheckoutDbSchema = typeof checkoutDbSchema
