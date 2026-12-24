import { sql, type SQLWrapper } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { isD1Client } from '@openprim/db/locking'
import { changedMeanwhile, transactional, writeOnce as writeOnceIn, type PlannedWrite } from '@openprim/db/one-write'
import type { PortableQuerier } from '@openprim/db/sqlite/d1'
import { FieldsLifecycleError } from './definition-lifecycle.js'
import type { FieldsSchema, FieldsTransaction } from './schema.js'

export { mustHold, type PlannedWrite } from '@openprim/db/one-write'

/** A PostgreSQL client or transaction, or a D1 client. */
export type FieldsDb = PortableQuerier<FieldsSchema>

export interface Reader { execute(query: SQLWrapper): Promise<unknown> }

/** Runs it in a transaction of any Drizzle client, or in a part of yours. */
export async function inTransaction<T>(db: FieldsDb, run: (tx: FieldsTransaction) => Promise<T>): Promise<T> {
  return transactional(db as Querier<FieldsSchema>).transaction((tx) => run(tx), { isolationLevel: 'read committed' })
}

/**
 * On PostgreSQL, whoever asks for the same lock waits here until the other transaction has ended. Changes of values also wait for
 * changes of definitions, which move or delete values, and the other way round.
 */
export async function inTurn(tx: Reader, lock: 'definitions' | `values:${string}`): Promise<void> {
  const key = (name: string) => sql`hashtextextended(${`@openprim/fields:${name}`}, 0)`
  if (lock === 'definitions') {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${key(lock)})`)
    return
  }
  try {
    // An import can take minutes, and nobody waits that long for a save. A `lock_timeout` of the app counts instead, and stays as it was.
    await tx.execute(sql`WITH app AS MATERIALIZED (SELECT current_setting('lock_timeout') AS waits)
      SELECT set_config('lock_timeout', CASE waits WHEN '0' THEN '10s' ELSE waits END, true) AS waiting, pg_advisory_xact_lock_shared(${key('definitions')}) AS definitions,
        pg_advisory_xact_lock(${key(lock)}) AS record, set_config('lock_timeout', waits, true) AS waited FROM app`)
  } catch (error) {
    if (!waitedTooLong(error)) throw error
    throw Object.assign(new FieldsLifecycleError('busy', 'an import, a change of a definition or another save of this record is still running. Try again in a moment'), { cause: error })
  }
}

function waitedTooLong(error: unknown): boolean {
  for (let cause = error; typeof cause === 'object' && cause !== null; cause = (cause as { cause?: unknown }).cause) {
    if ((cause as { code?: unknown }).code === '55P03') return true
  }
  return false
}

/** On D1, a change that others were faster than again and again ends with an error that says so. */
export async function orSayChanged<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (!changedMeanwhile(error)) throw error
    throw Object.assign(new FieldsLifecycleError('stale-version', 'something else changed at the same time, or a query of onChange refused'), { cause: error })
  }
}

/** Reads, decides and writes as one step, on both databases. Calls with the same `lock` take turns. A plan only reads. */
export async function writeOnce<T>(db: FieldsDb, lock: Parameters<typeof inTurn>[1], plan: (reader: Reader) => Promise<PlannedWrite<T>>): Promise<T> {
  const d1 = isD1Client(db)
  return orSayChanged(() => writeOnceIn<FieldsSchema, T>(db, {}, async (reader) => {
    if (!d1) await inTurn(reader, lock)
    return plan(reader)
  }))
}

export function rowsOf<Row>(result: unknown): readonly Row[] {
  return (Array.isArray(result) ? result : (result as { rows: Row[] }).rows) as readonly Row[]
}
