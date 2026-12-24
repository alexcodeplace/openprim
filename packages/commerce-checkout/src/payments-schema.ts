import { sql } from 'drizzle-orm'
import { boolean, index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import { ledgerSchema } from '@openprim/ledger'
import { CheckoutMigrateError } from './migrate.js'
import { checkoutDbSchema } from './schema.js'

/** How each order gets its money. The timer works from this table. */
export const checkoutPayment = pgTable('checkout_payment', {
  orderId: uuid('order_id').primaryKey(),
  provider: text('provider').notNull(),
  /** What the provider calls it: PayPal's order, or Stripe's payment intent. Empty until the provider answered. */
  paymentId: text('payment_id'),
  /** The provider's ID for the money. Empty until it came. */
  captureId: text('capture_id'),
  delivered: boolean('delivered').notNull().default(false),
  /** The provider took the money back, for example after a dispute. */
  reversed: boolean('reversed').notNull().default(false),
  /** Who asked for each refund: the user's ID under the ID of the refund. */
  refundedBy: jsonb('refunded_by').$type<Record<string, string>>().notNull().default({}),
  /** Nothing is left to do, so the timer leaves the order alone. */
  done: boolean('done').notNull().default(false),
  /** What a person should know about the order. */
  note: text('note'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('checkout_payment_payment_uq').on(table.provider, table.paymentId),
  uniqueIndex('checkout_payment_capture_uq').on(table.provider, table.captureId),
  index('checkout_payment_open_idx').on(table.checkedAt).where(sql`NOT ${table.done}`),
])

export const paymentsSchema = { checkoutPayment }
export const paymentsDbSchema = { ...checkoutDbSchema, ...ledgerSchema, ...paymentsSchema }
export type PaymentsDbSchema = typeof paymentsDbSchema

/** Makes the table. Run it after the installers of the orders, the checkout and the ledger. */
export async function pushPaymentsSchema<S extends typeof paymentsSchema>(db: Querier<S>): Promise<void> {
  try {
    await db.execute(sql`SELECT idempotency_key FROM ledger_entries LIMIT 0`)
    await db.execute(sql`SELECT operation_id FROM refund_intent LIMIT 0`)
    await db.execute(sql`SELECT provider_ref FROM checkout_cart LIMIT 0`)
    await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS checkout_payment (
      order_id uuid PRIMARY KEY,
      provider text NOT NULL,
      payment_id text,
      capture_id text,
      delivered boolean NOT NULL DEFAULT false,
      reversed boolean NOT NULL DEFAULT false,
      refunded_by jsonb NOT NULL DEFAULT '{}',
      done boolean NOT NULL DEFAULT false,
      note text,
      created_at timestamptz NOT NULL DEFAULT now(),
      checked_at timestamptz NOT NULL DEFAULT now()
    )`))
    await db.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS checkout_payment_payment_uq ON checkout_payment (provider, payment_id)`))
    await db.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS checkout_payment_capture_uq ON checkout_payment (provider, capture_id)`))
    await db.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS checkout_payment_open_idx ON checkout_payment (checked_at) WHERE NOT done`))
  } catch (error) {
    throw new CheckoutMigrateError(error instanceof Error ? error.message : String(error))
  }
}
