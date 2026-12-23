import { sql } from 'drizzle-orm'
import { bigint, check, index, pgTable, text, timestamp } from 'drizzle-orm/pg-core'

const moment = (name: string) => timestamp(name, { withTimezone: true })

/** Webhook events that a delivery works on or has finished. */
export const webhookEvents = pgTable('webhook_events', {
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
  status: text('status').$type<'pending' | 'settled'>().notNull(),
  providerRef: text('provider_ref'),
  claimedAt: moment('claimed_at').notNull(),
}, (table) => [
  check('charge_intents_status_ck', sql`${table.status} IN ('pending', 'settled')`),
  index('charge_intents_open_idx').on(table.claimedAt).where(sql`${table.status} = 'pending'`),
])

export const billingSchema = { webhookEvents, chargeIntents }
export type BillingSchema = typeof billingSchema
