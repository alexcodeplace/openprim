import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import type { PgDatabase } from 'drizzle-orm/pg-core'
import { fromDrizzle } from './from-drizzle.js'
import type { Querier, Schema, Transaction, TransactionalDatabase } from './index.js'
import { isD1Client, lock as waitFor, supportsPostgresTransactions } from './locking.js'
import { isD1BatchError, type D1BatchItem, type D1Client, type PortableQuerier } from './sqlite/d1.js'

/** What a plan reads from: D1 itself, or the transaction. */
export type Reader<S extends Schema = Record<string, never>> = Transaction<S> | D1Client<S>

export interface PlannedWrite<T> {
  /** What has to be true still when the writes run. D1 checks it in the same batch. PostgreSQL does not look at it, and needs a lock. */
  readonly checks: readonly SQL[]
  /** Queries that have not run yet, in the order in which they have to run. */
  readonly writes: readonly SQLWrapper[]
  readonly result: T
}

export interface WriteOnceOptions {
  /** On PostgreSQL, calls with the same name take turns. Leave it out when the plan locks the rows that it reads. */
  lock?: string
}

const D1_ATTEMPTS = 10

/** Any Drizzle client or transaction, as one of this package. One that has no transactions is refused. */
export function transactional<S extends Schema>(db: Querier<S>): TransactionalDatabase<S> {
  if (!supportsPostgresTransactions(db)) {
    throw new TypeError('this database client has no transactions. For Neon, use neon(url, schema) from @openprim/db/neon. For another Drizzle client that has them, use fromDrizzle(client) from @openprim/db')
  }
  return fromDrizzle(db as unknown as PgDatabase<any, S, any>)
}

/** A D1 statement that stops the whole batch, unless the condition holds. */
export const mustHold = (condition: SQL): SQL => sql`SELECT CASE WHEN ${condition} THEN 1 ELSE json_extract('not-json', '$') END AS ok`

/** Whether a D1 batch stopped because of `mustHold` or `d1AssertPreviousChanges`. */
export const changedMeanwhile = (error: unknown): boolean => isD1BatchError(error) && error.detail.includes('malformed JSON')

/** Runs what the plan gives as one D1 batch. When something changed since the plan read it, the plan is made again. So a plan only reads. */
export async function batchOnce<S extends Schema, T>(db: D1Client<S>, plan: () => Promise<{ readonly items: readonly D1BatchItem[]; readonly result: T }>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const { items: [first, ...others], result } = await plan()
    if (!first) return result
    try {
      await db.batch([first, ...others])
      return result
    } catch (error) {
      if (!changedMeanwhile(error) || attempt === D1_ATTEMPTS) throw error
    }
  }
}

/**
 * Reads, decides and writes as one step, on both databases. On PostgreSQL it is a transaction, or a part of yours. D1 has none: the writes
 * go as one batch that first checks what the plan has read, and when that changed, the plan is made again. So a plan only reads.
 */
export async function writeOnce<S extends Schema, T>(db: PortableQuerier<S>, { lock }: WriteOnceOptions, plan: (reader: Reader<S>) => Promise<PlannedWrite<T>>): Promise<T> {
  if (isD1Client(db)) {
    return batchOnce(db, async () => {
      const { checks, writes, result } = await plan(db)
      if (writes.length === 0) return { items: [], result }
      const holds = sql.join([sql`true`, ...checks.map((check) => sql`(${check})`)], sql` AND `)
      return { items: [db.prepare(mustHold(holds)), ...writes.map((write) => db.prepare(write))], result }
    })
  }
  // Every statement has to see what the others saved while this one waited, whatever the database does by default.
  return transactional(db as Querier<S>).transaction(async (tx) => {
    if (lock !== undefined) await waitFor(tx, lock)
    const { writes, result } = await plan(tx)
    for (const write of writes) await tx.execute(write)
    return result
  }, { isolationLevel: 'read committed' })
}
