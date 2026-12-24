import { index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'

export const jobsTable = pgTable('jobs', {
  id: uuid('id').primaryKey().defaultRandom(),
  type: text('type').notNull(),
  payload: jsonb('payload').notNull(),
  /** `pending`, `completed`, `failed` or `cancelled`. A job that runs is `pending` too, and due again when its time is over. */
  status: text('status').notNull().default('pending'),
  scheduledFor: timestamp('scheduled_for', { withTimezone: true }).notNull().defaultNow(),
  /** How often it was started. */
  attempts: integer('attempts').notNull().default(0),
  maxAttempts: integer('max_attempts').notNull().default(5),
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  processedAt: timestamp('processed_at', { withTimezone: true }),
  failedAt: timestamp('failed_at', { withTimezone: true }),
}, (table) => [index('jobs_due_idx').on(table.status, table.scheduledFor)])

export type JobRow = typeof jobsTable.$inferSelect

export const jobsSchema = { jobs: jobsTable }
export type JobsSchema = typeof jobsSchema

const DUE_INDEX = 'CREATE INDEX IF NOT EXISTS jobs_due_idx ON jobs (status, scheduled_for)'

export const jobsCreationSql = (): readonly string[] => [`CREATE TABLE IF NOT EXISTS jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    type text NOT NULL,
    payload jsonb NOT NULL,
    status text NOT NULL DEFAULT 'pending',
    scheduled_for timestamptz NOT NULL DEFAULT now(),
    attempts integer NOT NULL DEFAULT 0,
    max_attempts integer NOT NULL DEFAULT 5,
    last_error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    processed_at timestamptz,
    failed_at timestamptz
  )`, DUE_INDEX]

/** The table for D1, one statement each, for a migration file. `pushSchema` runs them for you. */
export const jobsD1Sql = (): readonly string[] => [`CREATE TABLE IF NOT EXISTS jobs (
    id text PRIMARY KEY,
    type text NOT NULL,
    payload text NOT NULL,
    status text NOT NULL DEFAULT 'pending',
    scheduled_for text NOT NULL,
    attempts integer NOT NULL DEFAULT 0,
    max_attempts integer NOT NULL DEFAULT 5,
    last_error text,
    created_at text NOT NULL,
    processed_at text,
    failed_at text
  )`, DUE_INDEX]
