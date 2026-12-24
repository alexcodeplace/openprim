import { neon as connect } from '@neondatabase/serverless'
import type { HTTPTransactionOptions, PoolClient } from '@neondatabase/serverless'
import type { Logger, SQLWrapper } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/neon-http'
import type { NeonHttpDatabase } from 'drizzle-orm/neon-http'
import type { PgRaw } from 'drizzle-orm/pg-core/query-builders/raw'
import { logBatch } from '../batch-log.js'
import type { Schema, TransactionalDatabase } from '../index.js'
import { markTransactional, withPlainRows } from '../transaction.js'
import { createNeonServerlessClient } from './neon-serverless.js'

export type NeonOptions = {
  /** For the queries over HTTP, such as a `signal`. You end its timers yourself. A transaction does not use them. */
  fetchOptions?: HTTPTransactionOptions<false, false>['fetchOptions']
  /** Drizzle's query logger. A batch is one query for it. It also gets the values that are sent. */
  logger?: Logger | undefined
}

export type NeonClient<S extends Schema> = Omit<NeonHttpDatabase<S>, 'transaction' | 'execute'> & {
  /** Gives a plain list of rows. It also fits into `batch`. */
  execute<Row extends Record<string, unknown> = Record<string, unknown>>(query: SQLWrapper | string): PgRaw<Row[]>
  /** Opens a connection for this transaction, and closes it at the end. */
  transaction: TransactionalDatabase<S>['transaction']
}

type PreparableItem = {
  _prepare(): { getQuery(): { readonly sql: string; readonly params: readonly unknown[] } }
}

/** Your database at Neon. A query goes over HTTP, which is the fastest for one, and a transaction gets a connection of its own. */
export function neon<S extends Schema>(url: string, schema?: S, { fetchOptions, logger }: NeonOptions = {}): NeonClient<S> {
  const db = drizzle(fetchOptions === undefined ? connect(url) : connect(url, { fetchOptions }), { schema, logger })
  if (logger !== undefined) {
    const batch = db.batch.bind(db)
    db.batch = async (items) => {
      // Drizzle's batch reads each statement by the same two calls. It gets the statements prepared here, because preparing
      // again would run default functions again and send other values than the logger saw.
      const prepared = items.map((item) => (item as unknown as PreparableItem)._prepare())
      logBatch(logger, prepared.map((query) => query.getQuery()))
      return batch(prepared.map((query) => ({ _prepare: () => query })) as unknown as typeof items)
    }
  }
  const transaction: TransactionalDatabase<S>['transaction'] = async (run, config) => {
    // On Workers, a connection belongs to one request, so none is kept for the next transaction.
    const connection = createNeonServerlessClient({ connectionString: url, schema, logger })
    // Without a listener, a connection that breaks between two queries would end a Node process. The next query fails anyway.
    connection.$client.on('error', () => undefined)
    const opened: PoolClient[] = []
    connection.$client.on('connect', (client: PoolClient) => {
      client.on('error', () => undefined)
      opened.push(client)
    })
    try {
      return await connection.transaction(run, config)
    } finally {
      // Drizzle keeps a connection on which `begin` failed, and closing would wait for it for ever.
      for (const client of opened) {
        try { client.release(true) } catch { /* It was given back already. */ }
      }
      // What was committed stays so, also when closing fails.
      await connection.close().catch(() => undefined)
    }
  }
  return markTransactional(withPlainRows(Object.assign(db, { transaction }))) as unknown as NeonClient<S>
}
