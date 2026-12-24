import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import { isD1Client, supportsPostgresTransactions } from '@openprim/db/locking'
import { isD1BatchError, type PortableQuerier } from '@openprim/db/sqlite/d1'
import { fromDrizzle, type Querier } from '@openprim/db'
import type { PgDatabase } from 'drizzle-orm/pg-core'
import { FieldsLifecycleError } from './definition-lifecycle.js'
import type { FieldsSchema, FieldsTransaction } from './schema.js'

/** A PostgreSQL client or transaction, or a D1 client. */
export type FieldsDb = PortableQuerier<FieldsSchema>

export interface Reader { execute(query: SQLWrapper): Promise<unknown> }

export interface PlannedWrite<T> {
  /** What has to be true still when the writes run. D1 checks it in the same batch, PostgreSQL holds a lock instead. */
  readonly checks: readonly SQL[]
  readonly writes: readonly SQLWrapper[]
  readonly result: T
}

export const D1_ATTEMPTS = 5

/** Runs it in a transaction of any Drizzle client, or in a part of yours. */
export async function inTransaction<T>(db: FieldsDb, run: (tx: FieldsTransaction) => Promise<T>): Promise<T> {
  if (!supportsPostgresTransactions(db as Querier<FieldsSchema>)) throw new TypeError('this database client has no transactions. For Neon, use neon(url, schema) from @openprim/db/neon. For another Drizzle client that has them, use fromDrizzle(client) from @openprim/db')
  return fromDrizzle(db as unknown as PgDatabase<any, FieldsSchema>).transaction((tx) => run(tx as unknown as FieldsTransaction))
}

/**
 * On PostgreSQL, whoever asks for the same lock waits here until the other transaction has ended. Changes of values also wait for
 * changes of definitions, which move or delete values, and the other way round.
 */
export async function inTurn(tx: Reader, lock: 'definitions' | `values:${string}`): Promise<void> {
  const key = (name: string) => sql`hashtextextended(${`@openprim/fields:${name}`}, 0)`
  if (lock !== 'definitions') await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(${key('definitions')})`)
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${key(lock)})`)
}

/** Whether a D1 batch stopped because something is not any more what the plan has read. */
export const stoppedByCheck = (error: unknown): boolean => isD1BatchError(error) && error.detail.includes('malformed JSON')

export const changedMeanwhile = (cause: unknown): FieldsLifecycleError =>
  Object.assign(new FieldsLifecycleError('stale-version', 'something else changed at the same time, or a query of onChange refused'), { cause })

/** A D1 statement that stops the whole batch, unless the condition holds. */
export const mustHold = (condition: SQL): SQL => sql`SELECT CASE WHEN ${condition} THEN 1 ELSE json_extract('not-json', '$') END AS ok`

/**
 * Reads, decides and writes as one step, on both databases. On PostgreSQL it is a transaction, or a part of yours, and calls with
 * the same `lock` take turns. D1 has neither: the writes go as one batch that first checks what the plan has read, and when
 * that changed, the plan is made again. So a plan only reads.
 */
export async function writeOnce<T>(db: FieldsDb, lock: Parameters<typeof inTurn>[1], plan: (reader: Reader) => Promise<PlannedWrite<T>>): Promise<T> {
  if (isD1Client(db)) {
    for (let attempt = 1; ; attempt++) {
      const { checks, writes, result } = await plan(db)
      if (writes.length === 0) return result
      try {
        await db.batch([db.prepare(mustHold(sql.join([sql`true`, ...checks.map((check) => sql`(${check})`)], sql` AND `))), ...writes.map((write) => db.prepare(write))])
        return result
      } catch (error) {
        if (!stoppedByCheck(error)) throw error
        if (attempt === D1_ATTEMPTS) throw changedMeanwhile(error)
      }
    }
  }
  return inTransaction(db, async (tx) => {
    await inTurn(tx, lock)
    const { writes, result } = await plan(tx)
    for (const write of writes) await tx.execute(write)
    return result
  })
}

export function rowsOf<Row>(result: unknown): readonly Row[] {
  return (Array.isArray(result) ? result : (result as { rows: Row[] }).rows) as readonly Row[]
}
