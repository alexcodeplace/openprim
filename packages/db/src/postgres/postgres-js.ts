import postgres from 'postgres'
import type { Logger } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import type { Schema, TransactionalDatabase } from '../index.js'
import { withTransactionIdentity, type Executes } from '../transaction.js'

type PostgresJsTransactionalDatabase<S extends Schema> = Omit<PostgresJsDatabase<S>, 'transaction' | 'execute'> & Executes & {
  transaction: TransactionalDatabase<S>['transaction']
}

export function createPostgresJsClient<S extends Schema>(opts: {
  connectionString: string
  schema?: S
  /** Drizzle's query logger. It also receives the bound parameter values. */
  logger?: Logger | undefined
}): PostgresJsTransactionalDatabase<S> {
  const client = postgres(opts.connectionString)
  return withTransactionIdentity(drizzle(client, { schema: opts.schema, logger: opts.logger })) as unknown as PostgresJsTransactionalDatabase<S>
}
