import { PGlite } from '@electric-sql/pglite'
import type { Logger } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import type { PgliteDatabase } from 'drizzle-orm/pglite'
import type { Schema, TransactionalDatabase } from '../index.js'
import { withTransactionIdentity, type Executes } from '../transaction.js'

export type PgliteClient<S extends Schema> = Omit<PgliteDatabase<S>, 'transaction' | 'execute'> & Executes & {
  transaction: TransactionalDatabase<S>['transaction']
  /** drizzle attaches the driver instance; declared so callers can close the database in teardown. */
  $client: PGlite
}

/** A Postgres inside your process, for tests and for trying things out. It forgets everything without a dataDir. */
export function pglite<S extends Schema>(schema?: S, { dataDir, logger }: {
  dataDir?: string | undefined
  /** Drizzle's query logger. It also receives the bound parameter values. */
  logger?: Logger | undefined
} = {}): PgliteClient<S> {
  const client = dataDir !== undefined ? new PGlite(dataDir) : new PGlite()
  return withTransactionIdentity(drizzle(client, { schema, logger })) as unknown as PgliteClient<S>
}
