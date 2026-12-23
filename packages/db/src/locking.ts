import { entityKind, sql, type SQL } from 'drizzle-orm'
import type { PgTransactionConfig } from 'drizzle-orm/pg-core'
import type { Dialect, Querier, Schema } from './index.js'
import type { D1Client, PortableQuerier } from './sqlite/d1.js'
import { TransactionCapabilityError } from './transaction.js'

/** Detects an interactive callback method and excludes Drizzle's Neon HTTP stubs. */
export function supportsPostgresTransactions<S extends Schema>(
  db: Querier<S>,
): db is Querier<S> & {
  transaction<T>(fn: (db: Querier<S>) => Promise<T>, config?: PgTransactionConfig): Promise<T>
} {
  if (typeof Reflect.get(db, 'transaction') !== 'function') return false
  // Drizzle's query-only Neon HTTP handles expose a transaction method that throws.
  const constructor: unknown = Reflect.get(db, 'constructor')
  const kind: unknown = typeof constructor === 'function' ? Reflect.get(constructor, entityKind) : undefined
  return kind !== 'NeonHttpDatabase' && kind !== 'NeonHttpTransaction'
}

/** Detects a D1 client. It has no transactions, but `batch` runs several statements as one. */
export function isD1Client<S extends Schema>(db: PortableQuerier<S>): db is D1Client<S> {
  return typeof Reflect.get(db, 'transaction') !== 'function'
    && typeof Reflect.get(db, 'prepare') === 'function' && typeof Reflect.get(db, 'batch') === 'function'
}

/**
 * For Postgres: a `CREATE … IF NOT EXISTS` that several servers may run at the same moment. They take turns, because otherwise
 * both can find nothing there, and one of them fails. It is one statement, so it also works without transactions. The statement
 * can't have parameters or a semicolon at its end.
 */
export function createInTurn(statement: string | SQL): SQL {
  const create = typeof statement === 'string' ? sql.raw(statement) : statement
  // The number says "openprim". It only has to be the same everywhere.
  return sql`DO $openprim$ BEGIN PERFORM pg_advisory_xact_lock(8030029660608948589); ${create}; END $openprim$`
}

/** Looks at the class, because a transaction of `@openprim/db` shows its class but not every method of it. */
function isOpenTransaction(db: object): boolean {
  let type: unknown = Object.getPrototypeOf(db)?.constructor
  while (typeof type === 'function') {
    if (Reflect.get(type, entityKind) === 'PgTransaction') return true
    type = Object.getPrototypeOf(type)
  }
  return false
}

/**
 * Execute fn under an advisory lock.
 * - Postgres: acquires pg_advisory_xact_lock(key) within the transaction `db`, and holds it until that transaction ends.
 *   Throws `TransactionCapabilityError` without calling fn when `db` is not an open transaction: the lock would end with
 *   its own statement.
 * - SQLite: passthrough (single-writer serializes at write-lock grain)
 *
 * BEHAVIORAL NOTE: PG blocks concurrent callers per-key; SQLite serializes
 * at coarser grain (the write lock). Callers needing fine-grained fairness
 * must know SQLite has different timing characteristics.
 */
export async function withAdvisoryLock<T>(
  db: Querier<any>,
  key: bigint,
  fn: () => Promise<T>,
  dialect: Dialect
): Promise<T> {
  if (dialect === 'sqlite') {
    // SQLite: single-writer, no per-key locking needed
    return fn()
  }

  if (!isOpenTransaction(db)) throw new TransactionCapabilityError('inactive')

  // Postgres: acquire advisory lock (released at tx end)
  await db.execute(sql`SELECT pg_advisory_xact_lock(${key})`)
  return fn()
}
