import { sql, eq } from 'drizzle-orm'
import {
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core'
import type { Querier } from '@openprim/db'
import { requeueNativeJobAfterFailure } from './db-poll/failure.js'

export const jobsTable = pgTable('jobs', {
  id: uuid('id').primaryKey().defaultRandom(),
  type: text('type').notNull(),
  payload: jsonb('payload').notNull(),
  status: text('status').notNull().default('pending'),
  scheduledFor: timestamp('scheduled_for', { withTimezone: true }).notNull().defaultNow(),
  attempts: integer('attempts').notNull().default(0),
  maxAttempts: integer('max_attempts').notNull().default(5),
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  processedAt: timestamp('processed_at', { withTimezone: true }),
  failedAt: timestamp('failed_at', { withTimezone: true }),
})

export type JobRow = typeof jobsTable.$inferSelect
export type NewJobRow = typeof jobsTable.$inferInsert

const schema = { jobs: jobsTable }
type JobsSchema = typeof schema

export async function claim<S extends JobsSchema>(
  db: Querier<S>,
  opts: { limit: number },
): Promise<JobRow[]> {
  const limit = opts.limit
  // Spec SQL preserved verbatim as the WHERE subquery; routed through the Drizzle
  // update builder + `.returning()` so columns hydrate to camelCase JobRow (Date,
  // not raw snake_case strings). Drizzle has no UPDATE…LIMIT → subquery-LIMIT form.
  return db
    .update(jobsTable)
    .set({ status: 'processing' })
    .where(sql`id IN (
      SELECT id FROM jobs
      WHERE status = 'pending' AND scheduled_for <= NOW()
      ORDER BY scheduled_for
      FOR UPDATE SKIP LOCKED
      LIMIT ${limit}
    )`)
    .returning()
}

export async function requeueAfterFailure<S extends JobsSchema>(
  db: Querier<S>,
  jobId: string,
  error: string,
): Promise<JobRow | undefined> {
  return requeueNativeJobAfterFailure(db, jobsTable, jobId, error)
}

export async function markJobCompleted<S extends JobsSchema>(
  db: Querier<S>,
  jobId: string,
): Promise<void> {
  await db
    .update(jobsTable)
    .set({ status: 'completed', processedAt: new Date() })
    .where(eq(jobsTable.id, jobId))
}

export { schema as jobsSchema }
export { pushSchema } from './db-poll/migrate.js'
