import postgres from 'postgres'
import type { Logger } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import type { Schema, TransactionalDatabase } from '../index.js'
import { withTransactionIdentity, type Executes } from '../transaction.js'

export type PostgresJsClient<S extends Schema> = Omit<PostgresJsDatabase<S>, 'transaction' | 'execute'> & Executes & {
  transaction: TransactionalDatabase<S>['transaction']
}

/** Your Postgres through the driver postgres. */
export function postgresJs<S extends Schema>(url: string, schema?: S, { logger }: {
  /** Drizzle's query logger. It also receives the bound parameter values. */
  logger?: Logger | undefined
} = {}): PostgresJsClient<S> {
  const client = postgres(url)
  return withTransactionIdentity(drizzle(client, { schema, logger })) as unknown as PostgresJsClient<S>
}
