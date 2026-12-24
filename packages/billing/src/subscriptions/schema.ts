import { sql } from 'drizzle-orm'
import { check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import type { SubscriptionStatus } from './provider.js'

const moment = (name: string) => timestamp(name, { withTimezone: true })

/** Every subscription that was started, at Stripe and at PayPal. */
export const billingSubscriptions = pgTable('billing_subscriptions', {
  /** The provider keeps it with the subscription. */
  id: uuid('id').primaryKey().defaultRandom(),
  owner: text('owner').notNull(),
  provider: text('provider').notNull(),
  /** The page where the buyer agrees, such as a Checkout Session. */
  startRef: text('start_ref'),
  providerRef: text('provider_ref'),
  customerRef: text('customer_ref'),
  /** The plan that is paid. */
  plan: text('plan').notNull(),
  priceRef: text('price_ref').notNull(),
  seats: integer('seats').notNull(),
  /** From the next payment on. */
  nextPlan: text('next_plan'),
  nextSeats: integer('next_seats'),
  status: text('status').$type<SubscriptionStatus>().notNull(),
  paidUntil: moment('paid_until'),
  /** With the days of grace. */
  activeUntil: moment('active_until'),
  /** It was canceled, and ends then. */
  endsAt: moment('ends_at'),
  /** All use ended here, after a refund or because you said so. No payment brings it back. */
  cutAt: moment('cut_at'),
  /** The provider still has to end it: `cut` and `second`, for one too many, at once, and `later` when the paid time is over. */
  endWanted: text('end_wanted').$type<'cut' | 'second' | 'later'>(),
  /** The last payment. */
  paidRef: text('paid_ref'),
  /** Refunds that only a webhook told us about: the payment and the amount of each. */
  refunds: jsonb('refunds').$type<Record<string, [payment: string, amount: string]>>().notNull().default({}),
  /** A price that belongs to no plan, and that you were told about. */
  unknownPrice: text('unknown_price'),
  /** The number of the last question to the provider, and of the last answer that was saved. */
  asked: integer('asked').notNull().default(0),
  answered: integer('answered').notNull().default(0),
  createdAt: moment('created_at').notNull().defaultNow(),
  /** It existed before this table. Payments from before then are in your books already. */
  adoptedAt: moment('adopted_at'),
  agreedAt: moment('agreed_at'),
  /** From then on the owner can start another one. */
  closedAt: moment('closed_at'),
  checkedAt: moment('checked_at'),
}, (table) => [
  check('billing_subscriptions_seats_ck', sql`${table.seats} > 0`),
  uniqueIndex('billing_subscriptions_provider_ref_idx').on(table.provider, table.providerRef),
  index('billing_subscriptions_owner_idx').on(table.owner),
])

/** What `onChange` said last about each owner. Whoever changes a subscription of an owner locks this row first. */
export const billingSubscriptionOwners = pgTable('billing_subscription_owners', {
  owner: text('owner').primaryKey(),
  reported: text('reported'),
  /** Set as long as `onChange` said `active`. */
  activeUntil: moment('active_until'),
}, (table) => [index('billing_subscription_owners_active_until_idx').on(table.activeUntil)])

export const subscriptionSchema = { billingSubscriptions, billingSubscriptionOwners }
export type SubscriptionSchema = typeof subscriptionSchema
