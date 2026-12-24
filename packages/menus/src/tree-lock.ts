import type { Querier, Transaction } from '@openprim/db'
import { lock, supportsPostgresTransactions } from '@openprim/db/locking'
import { on, type MenusDb } from './db.js'
import type { MenusSchema } from './schema.js'

/** On PostgreSQL, one at a time for each name, in a transaction. A client without transactions just runs it. */
export async function withMenuLock<T>(client: MenusDb, name: string, fn: (db: Querier<MenusSchema>) => Promise<T>): Promise<T> {
  const db = on(client)
  if (!supportsPostgresTransactions(db)) return fn(db)
  return db.transaction(async (tx) => {
    await lock(tx as unknown as Transaction<MenusSchema>, `@openprim/menus:${name}`)
    return fn(tx)
  }, { isolationLevel: 'read committed' })
}
