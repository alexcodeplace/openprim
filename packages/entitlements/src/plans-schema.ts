import type { Querier, Schema } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import { sql } from 'drizzle-orm'
import { bigint, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core'

/** Who has which plan. An owner without a row has the default plan. */
export const ownerPlans = pgTable('entitlement_plans', {
  owner: text('owner').primaryKey(),
  plan: text('plan').notNull(),
  /** From then on the owner has the default plan. Null has no end. */
  until: timestamp('until', { withTimezone: true }),
})

/** What one owner has on top of the plan. */
export const ownerExtras = pgTable('entitlement_extras', {
  owner: text('owner').notNull(),
  /** `features`, `monthly` or `limits`, as in `definePlans`. */
  kind: text('kind').notNull(),
  name: text('name').notNull(),
  /** So many more. Null for a feature. */
  amount: bigint('amount', { mode: 'number' }),
  until: timestamp('until', { withTimezone: true }),
}, (table) => [primaryKey({ name: 'entitlement_extras_pk', columns: [table.owner, table.kind, table.name] })])

export const plansSchema = { ownerPlans, ownerExtras }
export type PlansSchema = typeof plansSchema

/** Creates the two tables if they don't exist. With Drizzle Kit, export them from your schema file instead. */
export async function pushSchema<S extends Schema>(db: Querier<S>): Promise<void> {
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS entitlement_plans (
    owner text PRIMARY KEY,
    plan text NOT NULL,
    until timestamptz
  )`))
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS entitlement_extras (
    owner text NOT NULL,
    kind text NOT NULL,
    name text NOT NULL,
    amount bigint,
    until timestamptz,
    CONSTRAINT entitlement_extras_pk PRIMARY KEY (owner, kind, name)
  )`))
}
