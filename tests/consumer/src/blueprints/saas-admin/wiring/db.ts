/**
 * One database for the whole app, so that a change, its entry in the log, its job and its webhook are saved together or not at all. The
 * example runs on PGlite. In an app, `db` is `neon(url, schema)` from `@openprim/db/neon`, for example, and Drizzle Kit makes the tables.
 */
import { sql } from 'drizzle-orm'
import { index, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import { auditSchema, pushSchema as pushAudit } from '@openprim/audit'
import { apiKeysSchema, pushSchema as pushApiKeys } from '@openprim/auth/api-keys'
import { customAuthSchema, pushSchema as pushAuth } from '@openprim/auth/engine-custom'
import { linksSchema, pushSchema as pushLinks } from '@openprim/auth/links'
import { billingSchema, pushSchema as pushBilling } from '@openprim/billing/store-db'
import { pushSchema as pushSubscriptions, subscriptionSchema } from '@openprim/billing/subscriptions'
import type { PostgresTransaction, Querier } from '@openprim/db'
import { pglite } from '@openprim/db/pglite'
import { pushSchema as pushRateLimits, rateLimitSchema } from '@openprim/db/rate-limit'
import { plansSchema, pushSchema as pushPlans } from '@openprim/entitlements/plans'
import { jobsSchema, pushSchema as pushJobs } from '@openprim/jobs'
import { ledgerSchema, pushSchema as pushLedger } from '@openprim/ledger'
import { meteringSchema, pushSchema as pushMetering } from '@openprim/metering'
import { invitationsSchema, pushSchema as pushTeams } from '@openprim/tenancy/invitations'
import { tenantSchema } from '@openprim/tenancy/store-db'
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

const schema = {
  projects, reports,
  ...customAuthSchema, ...linksSchema, ...apiKeysSchema, ...rateLimitSchema, ...tenantSchema, ...invitationsSchema, ...plansSchema, ...meteringSchema,
  ...billingSchema, ...subscriptionSchema, ...ledgerSchema, ...auditSchema, ...jobsSchema, ...webhooksSchema,
}

export async function createDb() {
  const db = pglite(schema)
  await pushAuth(db)
  await pushLinks(db)
  await pushApiKeys(db)
  await pushRateLimits(db)
  await pushTeams(db)
  await pushPlans(db)
  await pushMetering(db)
  await pushBilling(db)
  await pushSubscriptions(db)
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
  ]) await db.execute(statement)
  return db
}

export type Db = Awaited<ReturnType<typeof createDb>>
/** The database, or a transaction of it. */
export type On = Querier<typeof schema>
export type Tx = PostgresTransaction<typeof schema>
