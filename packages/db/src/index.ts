import type { PgDatabase, PgQueryResultHKT, PgTransaction, PgTransactionConfig } from 'drizzle-orm/pg-core'
import type { ExtractTablesWithRelations } from 'drizzle-orm'
import type { Executes, TransactionCapability } from './transaction.js'

export {
  assertTransactionIdentity,
  getTransactionIdentity,
  isTransactionCapabilityError,
  TransactionCapabilityError,
  withTransactionIdentity,
} from './transaction.js'
export type { Executes, TransactionIdentity } from './transaction.js'
export { fromDrizzle } from './from-drizzle.js'
export { cursorAfter, type CursorRow, exactTime, olderThan, readCursor } from './cursor.js'

/** The host's drizzle schema (pgTables + relations). db core defines none — it is generic over this. */
export type Schema = Record<string, unknown>

/** A client for queries, without `transaction`. */
export type Database<S extends Schema = Record<string, never>> =
  Omit<PgDatabase<PgQueryResultHKT, S, ExtractTablesWithRelations<S>>, 'transaction' | 'execute'> & Executes

/** Dialect-neutral callback-only mutation handle. */
export type Transaction<S extends Schema = Record<string, never>> =
  TransactionCapability<S> & Executes

type PgTransactionHandle<S extends Schema> = Pick<
  PgTransaction<PgQueryResultHKT, S, ExtractTablesWithRelations<S>>,
  | 'query'
  | '$with'
  | '$count'
  | 'with'
  | 'select'
  | 'selectDistinct'
  | 'selectDistinctOn'
  | 'update'
  | 'insert'
  | 'delete'
  | 'refreshMaterializedView'
>

/** Strongly typed PostgreSQL handle supplied by PostgreSQL adapter callbacks. */
export type PostgresTransaction<S extends Schema = Record<string, never>> =
  PgTransactionHandle<S> &
  Transaction<S> & {
    transaction<T>(fn: (tx: PostgresTransaction<S>) => Promise<T>, config?: PgTransactionConfig): Promise<T>
  }

/** A client that can also do transactions. Every client of this package for Postgres is one. */
export type TransactionalDatabase<S extends Schema = Record<string, never>> = Database<S> & {
  transaction<T>(fn: (tx: PostgresTransaction<S>) => Promise<T>, config?: PgTransactionConfig): Promise<T>
}

/** The workhorse PostgreSQL query handle, in or out of a transaction. */
export type Querier<S extends Schema = Record<string, never>> = Database<S> | PostgresTransaction<S>

/** Dialect identifier for adapter selection */
export type Dialect = 'postgres' | 'sqlite'
