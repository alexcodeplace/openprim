import { createNeonOperation, type NeonOperationOptions } from './neon-operation.js'
import { Pool } from '@neondatabase/serverless'
import type { Logger } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/neon-serverless'
import type { NeonDatabase } from 'drizzle-orm/neon-serverless'
import type { Schema, TransactionalDatabase } from '../index.js'
import { withTransactionIdentity, type Executes } from '../transaction.js'
import { createOwnedNeonLifecycle, NeonCleanupError } from './neon-owned-lifecycle.js'
import { validateNeonTimeoutOptions, validateNeonTimeoutUrl, type NeonServerlessTimeoutOptions } from './neon-timeout-options.js'

export { NeonOwnedClientError, isNeonOwnedClientError, NeonCleanupError, isNeonCleanupError } from './neon-owned-lifecycle.js'
export { NeonServerlessConfigurationError, isNeonServerlessConfigurationError } from './neon-timeout-options.js'
export { NeonOperationError, isNeonOperationError } from './neon-operation.js'
export type { NeonOperationOptions } from './neon-operation.js'
export type { NeonServerlessTimeoutOptions } from './neon-timeout-options.js'

export type NeonServerlessTransactionalDatabase<S extends Schema> = Omit<NeonDatabase<S>, 'transaction' | 'execute'> & Executes & {
  /** Native owned SDK pool; bounded admission also applies to captured methods. */
  readonly $client: Pool
  transaction: TransactionalDatabase<S>['transaction']
  /** Ends this factory's pool. Bounded-mode success also confirms owned transport termination. */
  close(): Promise<void>
}

export type NeonServerlessTerminatingDatabase<S extends Schema> = NeonServerlessTransactionalDatabase<S> & {
  /** Seals owned SDK admission and confirms native operations and observed transports have settled. */
  terminate(): Promise<void>
}

type NeonServerlessClientOptions<S extends Schema> = {
  connectionString: string
  schema?: S
  /** Opts into validated timeouts, WebSocket transport and owned transaction/client settlement. */
  poolConfig?: NeonServerlessTimeoutOptions
  operation?: NeonOperationOptions
  /** Drizzle's query logger. It also receives the bound parameter values. */
  logger?: Logger | undefined
}

export function createNeonServerlessClient<S extends Schema>(opts: NeonServerlessClientOptions<S> & {
  operation: NeonOperationOptions
}): NeonServerlessTerminatingDatabase<S>
export function createNeonServerlessClient<S extends Schema>(opts: NeonServerlessClientOptions<S> & {
  poolConfig: NeonServerlessTimeoutOptions
}): NeonServerlessTerminatingDatabase<S>
export function createNeonServerlessClient<S extends Schema>(opts: NeonServerlessClientOptions<S>): NeonServerlessTransactionalDatabase<S>
export function createNeonServerlessClient<S extends Schema>(opts: NeonServerlessClientOptions<S>): NeonServerlessTransactionalDatabase<S> {
  const connectionString = opts.connectionString
  const schema = opts.schema
  const logger = opts.logger
  const poolConfig = opts.poolConfig
  const operationOptions = opts.operation
  const bounded = poolConfig !== undefined || operationOptions !== undefined
  const configured = poolConfig === undefined ? {} : validateNeonTimeoutOptions(poolConfig)
  const operation = operationOptions === undefined ? undefined : createNeonOperation(operationOptions)
  const timeouts = operation === undefined ? configured : operation.clamp(configured)
  if (bounded) validateNeonTimeoutUrl(connectionString)
  const pool = new Pool({
    ...(timeouts?.connectionTimeoutMillis === undefined ? {} : {
      connectionTimeoutMillis: timeouts.connectionTimeoutMillis,
    }),
    ...(timeouts?.query_timeout === undefined ? {} : { query_timeout: timeouts.query_timeout }),
    ...(timeouts?.statement_timeout === undefined ? {} : { statement_timeout: timeouts.statement_timeout }),
    connectionString,
  })
  const database = drizzle(pool, { schema, logger })
  let closePromise: Promise<void> | undefined
  let terminatePromise: Promise<void> | undefined
  const owned = bounded ? createOwnedNeonLifecycle(pool, schema, operation, logger) : undefined
  if (owned !== undefined) {
    Object.defineProperty(database, 'transaction', {
      configurable: true,
      value: owned.transaction,
      writable: true,
    })
  }
  if (owned !== undefined) {
    Object.defineProperty(database, 'terminate', { configurable: false, value: () => terminatePromise ??= owned.terminate().finally(() => operation?.dispose()), writable: false })
  }
  if (owned !== undefined) operation?.attach(owned.terminate)
  const branded = withTransactionIdentity(database)
  return Object.assign(branded, {
    close: (): Promise<void> => {
      if (owned !== undefined) return closePromise ??= owned.close().finally(() => operation?.dispose())
      return closePromise ??= Promise.resolve().then(() => pool.end()).catch(
        (error: unknown) => { throw new NeonCleanupError(error) },
      )
    },
  }) as unknown as NeonServerlessTransactionalDatabase<S>
}
