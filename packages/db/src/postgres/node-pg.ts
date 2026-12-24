import type { Logger } from 'drizzle-orm'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import type { Pool } from 'pg'
import type { Schema, TransactionalDatabase } from '../index.js'
import { withTransactionIdentity, type Executes } from '../transaction.js'

export type NodePgTransactionalDatabase<S extends Schema> = Omit<NodePgDatabase<S>, 'transaction' | 'execute'> & Executes & {
  transaction: TransactionalDatabase<S>['transaction']
}
export class NodePgConfigurationError extends Error {
  override readonly name = 'NodePgConfigurationError'
  readonly code = 'NODE_PG_CONFIGURATION' as const
  constructor(readonly field: 'pool' | 'schema') { super('NODE_PG_CONFIGURATION') }
}
export function isNodePgConfigurationError(error: unknown): error is NodePgConfigurationError {
  if (!error || typeof error !== 'object') return false
  const value = error as Record<string, unknown>
  return value.name === 'NodePgConfigurationError' && value.code === 'NODE_PG_CONFIGURATION'
    && value.message === value.code && (value.field === 'pool' || value.field === 'schema')
}
/** The host owns the Pool; this adapter supplies the concrete driver with authentic callback types. */
export function createNodePgClient<S extends Schema>(opts: {
  pool: Pool
  schema: S
  /** Drizzle's query logger. It also receives the bound parameter values. */
  logger?: Logger | undefined
}): NodePgTransactionalDatabase<S> {
  if (!opts || !opts.pool || typeof opts.pool.query !== 'function' || typeof opts.pool.connect !== 'function'
    || typeof opts.pool.end !== 'function') throw new NodePgConfigurationError('pool')
  if (!opts.schema || typeof opts.schema !== 'object' || Array.isArray(opts.schema)) throw new NodePgConfigurationError('schema')
  return withTransactionIdentity(drizzle(opts.pool, { schema: opts.schema, logger: opts.logger })) as unknown as NodePgTransactionalDatabase<S>
}
