import { integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import type { Querier } from '@openprim/db'

/** Jobs of an earlier version. `createJobs({ …, outbox: true })` runs what waits here. New ones go into `jobsTable` with `jobs.add`. */
export const outboxTable = pgTable('outbox', {
  id: uuid('id').primaryKey().defaultRandom(),
  aggregateType: text('aggregate_type').notNull(),
  aggregateId: text('aggregate_id').notNull(),
  eventType: text('event_type').notNull(),
  payload: jsonb('payload').notNull(),
  processedAt: timestamp('processed_at', { withTimezone: true }),
  failedAt: timestamp('failed_at', { withTimezone: true }),
  retryCount: integer('retry_count').notNull().default(0),
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const outboxSchema = { outbox: outboxTable }

/** For packages that still write here. In your own code, take `jobs.add`. */
export async function insertOutboxRow<S extends typeof outboxSchema>(
  db: Querier<S>, values: typeof outboxTable.$inferInsert,
): Promise<typeof outboxTable.$inferSelect> {
  const [row] = await db.insert(outboxTable).values(values).returning()
  if (!row) throw new Error('insertOutboxRow: insert returned no row')
  return row
}

export { pushSchema } from './outbox/migrate.js'
