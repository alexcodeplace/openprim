import type { PgDatabase, PgTransaction } from 'drizzle-orm/pg-core'
import type { PostgresTransaction, Schema, TransactionalDatabase } from './index.js'
import { createFacade, isDrizzleTransaction, isOwnHandle, withTransactionIdentity } from './transaction.js'

/** One handle for each client and each transaction, so that two calls with the same one are known to belong together. */
const handles = new WeakMap<object, object>()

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
  let own = handles.get(handle)
  if (!own) {
    own = isDrizzleTransaction(handle)
      ? createFacade(handle, () => true, (operation) => Promise.resolve(operation))
      : withTransactionIdentity(Object.create(handle) as object)
    handles.set(handle, own)
  }
  return own
}
