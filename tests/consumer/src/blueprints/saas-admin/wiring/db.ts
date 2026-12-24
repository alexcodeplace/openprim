/**
 * One database for the whole app, so that a change, its entry in the log, its job and its webhook are saved together or not at all. The
 * example runs on PGlite. In an app, `db` is `neon(url, schema)` from `@openprim/db/neon`, for example, and Drizzle Kit makes the tables.
 */
import { sql } from 'drizzle-orm'
import { bigint, index, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import { auditSchema, pushSchema as pushAudit } from '@openprim/audit'
import { apiKeysSchema, pushSchema as pushApiKeys } from '@openprim/auth/api-keys'
import { customAuthSchema, pushSchema as pushAuth } from '@openprim/auth/engine-custom'
import { linksSchema, pushSchema as pushLinks } from '@openprim/auth/links'
import { billingSchema, pushSchema as pushBilling } from '@openprim/billing/store-db'
import type { PostgresTransaction, Querier } from '@openprim/db'
import { pglite } from '@openprim/db/pglite'
import { pushSchema as pushRateLimits, rateLimitSchema } from '@openprim/db/rate-limit'
import { entitlementsSchema, pushSchema as pushEntitlements } from '@openprim/entitlements'
import { jobsSchema, pushSchema as pushJobs } from '@openprim/jobs'
import { ledgerSchema, pushSchema as pushLedger } from '@openprim/ledger'
import { meteringSchema, pushSchema as pushMetering, type MeteringSchema } from '@openprim/metering'
import { pushSchema as pushTeams, tenantSchema } from '@openprim/tenancy/store-db'
import { pushSchema as pushWebhooks, webhooksSchema } from '@openprim/webhooks'

const createdAt = timestamp('created_at', { withTimezone: true }).notNull().defaultNow()

/** What your app is about. Every row says whose it is. */
export const projects = pgTable('projects', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  teamId: text('team_id').notNull(),
  name: text('name').notNull(),
  createdAt,
}, (table) => [index('projects_team_idx').on(table.teamId, table.createdAt)])

export const reports = pgTable('reports', {
  id: text('id').primaryKey(),
  teamId: text('team_id').notNull(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  /** Null until the job has made it. */
  content: text('content'),
  createdAt,
}, (table) => [index('reports_team_idx').on(table.teamId, table.createdAt)])

/** Which team pays with which subscription at PayPal. */
export const subscriptions = pgTable('subscriptions', {
  id: text('id').primaryKey(),
  teamId: text('team_id').notNull(),
  /** Null until the first payment. */
  paidUntil: timestamp('paid_until', { withTimezone: true }),
  /** The payment that it is paid with until then, and how much that was, for when it is refunded. */
  paymentId: text('payment_id'),
  amount: bigint('amount', { mode: 'bigint' }),
  createdAt,
}, (table) => [index('subscriptions_team_idx').on(table.teamId, table.createdAt)])

const schema = {
  projects, reports, subscriptions,
  ...customAuthSchema, ...linksSchema, ...apiKeysSchema, ...rateLimitSchema, ...tenantSchema, ...entitlementsSchema, ...meteringSchema,
  ...billingSchema, ...ledgerSchema, ...auditSchema, ...jobsSchema, ...webhooksSchema,
}

export async function createDb() {
  const db = pglite(schema)
  await pushAuth(db)
  await pushLinks(db)
  await pushApiKeys(db)
  await pushRateLimits(db)
  await pushTeams(db)
  await pushEntitlements(db)
  // It takes a client that knows only its own tables.
  await pushMetering(db as unknown as Querier<MeteringSchema>)
  await pushBilling(db)
  await pushLedger(db)
  await pushAudit(db)
  await pushJobs(db)
  await pushWebhooks(db)
  for (const statement of [
    sql`CREATE TABLE IF NOT EXISTS projects (id text PRIMARY KEY, team_id text NOT NULL, name text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`,
    sql`CREATE INDEX IF NOT EXISTS projects_team_idx ON projects (team_id, created_at)`,
    sql`CREATE TABLE IF NOT EXISTS reports (
      id text PRIMARY KEY, team_id text NOT NULL, project_id text NOT NULL REFERENCES projects (id) ON DELETE CASCADE, content text,
      created_at timestamptz NOT NULL DEFAULT now())`,
    sql`CREATE INDEX IF NOT EXISTS reports_team_idx ON reports (team_id, created_at)`,
    sql`CREATE TABLE IF NOT EXISTS subscriptions (
      id text PRIMARY KEY, team_id text NOT NULL, paid_until timestamptz, payment_id text, amount bigint, created_at timestamptz NOT NULL DEFAULT now())`,
    sql`CREATE INDEX IF NOT EXISTS subscriptions_team_idx ON subscriptions (team_id, created_at)`,
  ]) await db.execute(statement)
  return db
}

export type Db = Awaited<ReturnType<typeof createDb>>
/** The database, or a transaction of it. */
export type On = Querier<typeof schema>
export type Tx = PostgresTransaction<typeof schema>
