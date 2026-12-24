import { entityKind, sql, type SQL } from 'drizzle-orm'
import type { PgTransactionConfig } from 'drizzle-orm/pg-core'
import type { PostgresTransaction, Querier, Schema, Transaction } from './index.js'
import type { D1Client, PortableQuerier } from './sqlite/d1.js'
import { isDrizzleTransaction, isMarkedTransactional, TransactionCapabilityError } from './transaction.js'

/** Whether `db.transaction` works. Drizzle's own client for Neon over HTTP has the method, and it only throws. */
export function supportsPostgresTransactions<S extends Schema>(
  db: Querier<S>,
): db is Querier<S> & {
  transaction<T>(fn: (tx: PostgresTransaction<S>) => Promise<T>, config?: PgTransactionConfig): Promise<T>
} {
  if (typeof Reflect.get(db, 'transaction') !== 'function') return false
  if (isMarkedTransactional(db)) return true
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
 *
 * In a transaction of the app, the others wait until it has ended. The same transaction can call it again. A call inside with another client
 * than the transaction would wait for ever.
 */
export function createInTurn(statement: string | SQL): SQL {
  const create = typeof statement === 'string' ? sql.raw(statement) : statement
  // The number says "openprim". It only has to be the same everywhere.
  return sql`DO $openprim$ BEGIN PERFORM pg_advisory_xact_lock(8030029660608948589); ${create}; END $openprim$`
}

/**
 * One at a time: whoever asks for the same name in another transaction waits here until yours has ended. Give the name everything that makes it
 * the same work, such as `invoice-number:${shopId}`.
 *
 * Only for a transaction of Postgres. Anywhere else the lock would end with its own statement, so that throws
 * `TransactionCapabilityError`. On D1, a `batch` is one at a time already.
 */
export async function lock<S extends Schema>(tx: Transaction<S>, name: string): Promise<void> {
  // An empty name is a variable that is missing, and everybody would wait for everybody.
  if (typeof name !== 'string' || !name.trim()) throw new TypeError('the name of a lock must not be empty')
  if (!isDrizzleTransaction(tx)) throw new TransactionCapabilityError('inactive')
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${name}, 0))`)
}
