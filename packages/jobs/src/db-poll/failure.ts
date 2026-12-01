import { eq, sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import type { JobRow, jobsSchema, jobsTable } from '../db-poll.js'

/** Shared across native attempts and leased attempts with an optional checked deadline. */
export async function requeueNativeJobAfterFailure<S extends typeof jobsSchema>(
  db: Querier<S>,
  table: typeof jobsTable,
  jobId: string,
  error: string,
  retryAt?: Date,
): Promise<JobRow | undefined> {
  const [row] = await db.select().from(table).where(eq(table.id, jobId)).limit(1)
  if (!row) return undefined

  const nextAttempts = row.attempts + 1
  if (nextAttempts >= row.maxAttempts) {
    const [failed] = await db
      .update(table)
      .set({
        status: 'failed',
        attempts: nextAttempts,
        lastError: error,
        failedAt: new Date(),
      })
      .where(eq(table.id, jobId))
      .returning()
    return failed
  }

  const delayMinutes = 2 ** nextAttempts
  const [requeued] = await db
    .update(table)
    .set({
      status: 'pending',
      attempts: nextAttempts,
      lastError: error,
      scheduledFor: retryAt ?? sql`NOW() + (${delayMinutes} * INTERVAL '1 minute')`,
    })
    .where(eq(table.id, jobId))
    .returning()
  return requeued
}
