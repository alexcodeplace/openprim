import { sql } from 'drizzle-orm'
import { bigint, check, index, pgTable, text, timestamp } from 'drizzle-orm/pg-core'

const moment = (name: string) => timestamp(name, { withTimezone: true })

/** Webhook events that a delivery works on or has finished. */
export const webhookEvents = pgTable('webhook_events', {
  /** The ID from the provider, after the name of the store if it has one. Payments, refunds and deliveries have rows of their own. */
  eventId: text('event_id').primaryKey(),
  claimedAt: moment('claimed_at'),
  claimToken: text('claim_token'),
  processedAt: moment('processed_at'),
})

/** Charges, saved before the provider hears of them. */
export const chargeIntents = pgTable('charge_intents', {
  chargeKey: text('charge_key').primaryKey(),
  amount: bigint('amount', { mode: 'number' }).notNull(),
  currency: text('currency').notNull(),
  /** `failed` can't be paid any more. Every other status than `settled` and `failed` is open, also one that isn't ours. */
  status: text('status').$type<'pending' | 'settled' | 'failed'>().notNull(),
  providerRef: text('provider_ref'),
  claimedAt: moment('claimed_at').notNull(),
  /** When `reconcileOpenCharges` last took it. */
  checkedAt: moment('checked_at'),
}, (table) => [
  check('charge_intents_status_ck', sql`${table.status} IN ('pending', 'settled', 'failed')`),
  index('charge_intents_open_idx').on(table.claimedAt).where(sql`${table.status} NOT IN ('settled', 'failed')`),
])

export const billingSchema = { webhookEvents, chargeIntents }
export type BillingSchema = typeof billingSchema
