import { fromDrizzle, type Querier } from '@openprim/db'
import { isD1Client, supportsPostgresTransactions } from '@openprim/db/locking'
import { isD1BatchError, type D1Client } from '@openprim/db/sqlite/d1'
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import type { PgDatabase } from 'drizzle-orm/pg-core'
import type { ContentDb } from './query.js'
import type { ContentSchema, ContentTransaction } from './schema.js'

/** What a plan reads from: D1 itself, or the transaction. */
export type Reader = ContentTransaction | D1Client<ContentSchema>

export interface PlannedWrite<T> {
  /** What has to be true still when the writes run. D1 checks it in the same batch, PostgreSQL holds a lock instead. */
  readonly checks: readonly SQL[]
  readonly writes: readonly SQLWrapper[]
  readonly result: T
}

export const D1_ATTEMPTS = 5

/** Any Drizzle client or transaction, and those of `@openprim/db`. */
export function postgres(db: ContentDb) {
  if (!supportsPostgresTransactions(db as Querier<ContentSchema>)) throw new TypeError('this database client has no transactions. For Neon, use neon(url, schema) from @openprim/db/neon. For another Drizzle client that has them, use fromDrizzle(client) from @openprim/db')
  return fromDrizzle(db as unknown as PgDatabase<any, ContentSchema>)
}

/** What a D1 batch says when one of its checks no longer holds. */
export const changedMeanwhile = (error: unknown): boolean => isD1BatchError(error) && error.detail.includes('malformed JSON')

/**
 * Reads, decides and writes as one step, on both databases. On PostgreSQL it is a transaction, or a part of yours, and calls with
 * the same `lock` take turns. D1 has neither: the writes go as one batch that first checks what the plan has read, and when
 * that changed, the plan is made again. So a plan only reads.
 */
export async function writeOnce<T>(db: ContentDb, lock: string, plan: (reader: Reader) => Promise<PlannedWrite<T>>): Promise<T> {
  if (!isD1Client(db)) {
    return postgres(db).transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`@openprim/content:${lock}`}, 0))`)
      const { writes, result } = await plan(tx)
      for (const write of writes) await tx.execute(write)
      return result
    })
  }
  for (let attempt = 1; ; attempt++) {
    const { checks, writes, result } = await plan(db)
    if (writes.length === 0) return result
    const holds = sql.join([sql`true`, ...checks.map((check) => sql`(${check})`)], sql` AND `)
    try {
      await db.batch([db.prepare(sql`SELECT CASE WHEN ${holds} THEN 1 ELSE json_extract('not-json', '$') END AS ok`), ...writes.map((write) => db.prepare(write))])
      return result
    } catch (error) {
      if (!changedMeanwhile(error) || attempt === D1_ATTEMPTS) throw error
    }
  }
}
