import type { PgDatabase, PgTransaction } from 'drizzle-orm/pg-core'
import type { PostgresTransaction, Schema, TransactionalDatabase } from './index.js'
import { createFacade, isOwnHandle, withTransactionIdentity } from './transaction.js'

/** The name that Drizzle gives its classes. Read by the symbol, so that this file needs no code of Drizzle. */
const ENTITY_KIND = Symbol.for('drizzle:entityKind')

function isDrizzleTransaction(handle: object): boolean {
  let type: unknown = Object.getPrototypeOf(handle)?.constructor
  while (typeof type === 'function') {
    if (Reflect.get(type, ENTITY_KIND) === 'PgTransaction') return true
    type = Object.getPrototypeOf(type)
  }
  return false
}

/** One handle per transaction, so that two calls in it are known to be in the same one. */
const transactions = new WeakMap<object, object>()

/**
 * Lets the packages use the Drizzle client or the open transaction that your app already has. Your own handle stays as it is, and
 * both write in the same transaction. A handle of `@openprim/db` comes back unchanged.
 *
 * Your own transaction does not tell us when it is over, and it can't see an error that you caught inside it. A client from
 * `fromDrizzle(db)` or from this package checks both, for the transactions that it opens itself.
 */
export function fromDrizzle<S extends Schema>(handle: PgTransaction<any, S, any>): PostgresTransaction<S>
export function fromDrizzle<S extends Schema>(handle: PgDatabase<any, S, any>): TransactionalDatabase<S>
export function fromDrizzle(handle: object): unknown {
  if (isOwnHandle(handle)) return handle
  if (!isDrizzleTransaction(handle)) return withTransactionIdentity(Object.create(handle) as object)
  let own = transactions.get(handle)
  if (!own) {
    own = createFacade(handle, () => true, (operation) => Promise.resolve(operation))
    transactions.set(handle, own)
  }
  return own
}
