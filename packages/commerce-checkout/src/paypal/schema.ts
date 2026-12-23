import { sql } from 'drizzle-orm'
import { boolean, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import type { Querier } from '@openprim/db'
import { ledgerSchema } from '@openprim/ledger'
import { CheckoutMigrateError } from '../migrate.js'
import { checkoutDbSchema } from '../schema.js'

/** Your orders that are paid with PayPal. */
export const paypalOrders = pgTable('paypal_orders', {
  orderId: uuid('order_id').primaryKey(),
  /** PayPal's order. Empty until PayPal answered. */
  paypalId: text('paypal_id'),
  /** PayPal's ID for the payment. Empty until the money came. */
  captureId: text('capture_id'),
  delivered: boolean('delivered').notNull().default(false),
  /** PayPal took the payment back, for example after a dispute. */
  reversed: boolean('reversed').notNull().default(false),
  /** Nothing is left to do, so the timer leaves the order alone. */
  done: boolean('done').notNull().default(false),
  /** What a person should know about the order. */
  note: text('note'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('paypal_orders_paypal_uq').on(table.paypalId),
  uniqueIndex('paypal_orders_capture_uq').on(table.captureId),
  index('paypal_orders_open_idx').on(table.checkedAt).where(sql`NOT ${table.done}`),
])

export const paypalSchema = { paypalOrders }
export const paypalDbSchema = { ...checkoutDbSchema, ...ledgerSchema, ...paypalSchema }
export type PaypalDbSchema = typeof paypalDbSchema

/** Makes the table. Run it after the installers of the orders, the checkout and the ledger. */
export async function pushPaypalSchema<S extends typeof paypalSchema>(db: Querier<S>): Promise<void> {
  try {
    await db.execute(sql`SELECT idempotency_key FROM ledger_entries LIMIT 0`)
    await db.execute(sql`SELECT operation_id FROM refund_intent LIMIT 0`)
    await db.execute(sql`CREATE TABLE IF NOT EXISTS paypal_orders (
      order_id uuid PRIMARY KEY,
      paypal_id text,
      capture_id text,
      delivered boolean NOT NULL DEFAULT false,
      reversed boolean NOT NULL DEFAULT false,
      done boolean NOT NULL DEFAULT false,
      note text,
      created_at timestamptz NOT NULL DEFAULT now(),
      checked_at timestamptz NOT NULL DEFAULT now()
    )`)
    await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS paypal_orders_paypal_uq ON paypal_orders (paypal_id)`)
    await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS paypal_orders_capture_uq ON paypal_orders (capture_id)`)
    await db.execute(sql`CREATE INDEX IF NOT EXISTS paypal_orders_open_idx ON paypal_orders (checked_at) WHERE NOT done`)
  } catch (error) {
    throw new CheckoutMigrateError(error instanceof Error ? error.message : String(error))
  }
}
