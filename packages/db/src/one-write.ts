import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import type { PgDatabase } from 'drizzle-orm/pg-core'
import { fromDrizzle } from './from-drizzle.js'
import type { Querier, Schema, Transaction, TransactionalDatabase } from './index.js'
import { isD1Client, lock as waitFor, supportsPostgresTransactions } from './locking.js'
import { D1BatchError, isD1BatchError, type D1BatchItem, type D1Client, type PortableQuerier } from './sqlite/d1.js'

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

/** On a client that `together` hands out, the statements of each write that wait for the one batch at the end. Found by any copy of this package. */
const WAITING = Symbol.for('@openprim/db.waiting')
type Waiting = (readonly D1BatchItem[])[]
const waitingOn = (db: object) => Reflect.get(db, WAITING) as Waiting | undefined

/** Runs what the plan gives as one D1 batch. When something changed since the plan read it, the plan is made again. So a plan only reads. */
export async function batchOnce<S extends Schema, T>(db: D1Client<S>, plan: () => Promise<{ readonly items: readonly D1BatchItem[]; readonly result: T }>): Promise<T> {
  const waiting = waitingOn(db)
  if (waiting) {
    const { items, result } = await plan()
    waiting.push(items)
    return result
  }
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
      // With nothing to write there is nothing to check, except in `together`, where others still write because of what this one has read.
      if (writes.length === 0 && (checks.length === 0 || !waitingOn(db))) return { items: [], result }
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

/**
 * Several changes as one: `together(db, async (db) => { await publish(db, …); await setValues(db, …) })`. All of them are saved, or none.
 * Give each call the `db` that you get.
 *
 * On PostgreSQL it is a transaction, or a part of yours. On D1 the calls write in one batch at the end, each with its own checks, and when
 * something changed meanwhile, all of it runs again. So do nothing else in there, such as sending an email. A call sees what was there
 * before, and not what the calls before it are about to write. When one of them never fits, the error says which one.
 */
export async function together<S extends Schema, T>(db: PortableQuerier<S>, run: (db: PortableQuerier<S>) => Promise<T>): Promise<T> {
  if (!isD1Client(db)) return transactional(db as Querier<S>).transaction((tx) => run(tx), { isolationLevel: 'read committed' })
  let parts: Waiting = []
  try {
    return await batchOnce(db, async () => {
      const waiting: Waiting = parts = []
      const joined = new Proxy(db, { get: (client, name, self) => (name === WAITING ? waiting : Reflect.get(client, name, self)) })
      return { result: await run(joined), items: waiting.flat() }
    })
  } catch (error) {
    if (!isD1BatchError(error) || !changedMeanwhile(error) || waitingOn(db)) throw error
    const part = await partThatStops(db, parts)
    throw part === undefined ? error : new D1BatchError(`${error.detail} (write ${part} of ${parts.length} in together)`)
  }
}

/** Always fails, with another error than `mustHold`. */
const NEVER = sql`SELECT abs(-9223372036854775807 - 1)`

/** Which write does not fit, counted from 1. It tries the first one, then the first two, and so on. NEVER at the end keeps each try from being saved. */
async function partThatStops<S extends Schema>(db: D1Client<S>, parts: Waiting): Promise<number | undefined> {
  for (let count = 1; count <= parts.length; count++) {
    const error: unknown = await db.batch([db.prepare(sql`SELECT 1`), ...parts.slice(0, count).flat(), db.prepare(NEVER)]).then(() => undefined, (thrown: unknown) => thrown)
    if (changedMeanwhile(error)) return count
  }
  return undefined
}

const READING = Symbol.for('@openprim/db.reading')
const READINGS = 6

/**
 * Reads several things as they were at one moment. On Postgres it is a transaction. D1 has none for reading, so there it reads until two
 * readings are the same: that is how it was in between. `read` only reads, and what it gives has to be the same when nothing changed.
 */
export async function readTogether<S extends Schema, T>(db: PortableQuerier<S>, read: (db: PortableQuerier<S>) => Promise<T>): Promise<T> {
  if (!isD1Client(db)) return transactional(db as Querier<S>).transaction((tx) => read(tx), { isolationLevel: 'repeatable read' })
  if (Reflect.get(db, READING)) return read(db)
  const inside = new Proxy(db, { get: (client, name, self) => (name === READING ? true : Reflect.get(client, name, self)) })
  let before: string | undefined
  for (let reading = 0; reading < READINGS; reading++) {
    const result = await read(inside), now = JSON.stringify(result)
    if (now === before) return result
    before = now
  }
  throw new ChangedWhileReadingError()
}

export class ChangedWhileReadingError extends Error {
  get publicError() { return { code: 'CHANGED_MEANWHILE', status: 409 } }
  override readonly name = 'ChangedWhileReadingError'
  constructor() { super('it changed during every reading, so there is no result. Try again') }
}
