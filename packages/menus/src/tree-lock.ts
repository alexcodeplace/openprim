import type { Querier, Transaction } from '@openprim/db'
import { lock, supportsPostgresTransactions } from '@openprim/db/locking'
import { on, type MenusDb } from './db.js'
import type { MenusSchema } from './schema.js'

/** On PostgreSQL, one at a time for each name, in a transaction. */
export async function withMenuLock<T>(client: MenusDb, name: string, fn: (db: Querier<MenusSchema>) => Promise<T>): Promise<T> {
  const db = on(client)
  if (!supportsPostgresTransactions(db)) throw new TypeError('this database client has no transactions. For Neon, use neon(url, schema) from @openprim/db/neon. For another Drizzle client that has them, use fromDrizzle(client) from @openprim/db')
  return db.transaction(async (tx) => {
    await lock(tx as unknown as Transaction<MenusSchema>, `@openprim/menus:${name}`)
    return fn(tx)
  }, { isolationLevel: 'read committed' })
}
