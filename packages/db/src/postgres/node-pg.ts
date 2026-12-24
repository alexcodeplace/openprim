import type { Logger } from 'drizzle-orm'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import type { Schema, TransactionalDatabase } from '../index.js'
import { withTransactionIdentity, type Executes } from '../transaction.js'

export type NodePgTransactionalDatabase<S extends Schema> = Omit<NodePgDatabase<S>, 'transaction' | 'execute'> & Executes & {
  transaction: TransactionalDatabase<S>['transaction']
  /** Ends the pool that nodePg opened for an address, also when you call it twice. A pool of your own stays open. */
  close(): Promise<void>
}
export type NodePgOptions = {
  /** Drizzle's query logger. It also receives the bound parameter values. */
  logger?: Logger | undefined
  /** Hears of a connection that breaks while nobody uses it. Only for a pool that nodePg opened, and console.error without it. */
  onError?: ((error: Error) => void) | undefined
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
/**
 * Your Postgres through the driver pg, from an address or from a pool of your own. An address opens a pool, so call it once per
 * process on Node, and once per request on Workers.
 */
export function nodePg<S extends Schema>(urlOrPool: string | Pool, schema: S, options: NodePgOptions = {}): NodePgTransactionalDatabase<S> {
  const { logger, onError = (error: Error) => console.error(error) } = options
  const isUrl = typeof urlOrPool === 'string'
  if (isUrl ? urlOrPool.trim() === '' : !urlOrPool || typeof urlOrPool.query !== 'function' || typeof urlOrPool.connect !== 'function'
    || typeof urlOrPool.end !== 'function') throw new NodePgConfigurationError('pool')
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) throw new NodePgConfigurationError('schema')
  const pool = isUrl ? new Pool({ connectionString: urlOrPool }) : urlOrPool
  // Without a listener, a connection that breaks while nobody uses it would end the process.
  if (isUrl) pool.on('error', onError)
  // The same while a transaction uses it. The next query of the transaction fails.
  if (isUrl) pool.on('connect', (client) => { client.on('error', () => undefined) })
  const db = withTransactionIdentity(drizzle(pool, { schema, logger }))
  let closing: Promise<void> | undefined
  const close = async () => { if (isUrl) await (closing ??= pool.end()) }
  return Object.assign(db, { close }) as unknown as NodePgTransactionalDatabase<S>
}
