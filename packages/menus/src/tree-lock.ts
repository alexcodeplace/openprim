import type { Querier } from '@openprim/db'
import { supportsPostgresTransactions, withAdvisoryLock } from '@openprim/db/locking'
import { on, type MenusDb } from './db.js'
import type { MenusSchema } from './schema.js'

const encoder = new TextEncoder()

/** Signed 64-bit advisory-lock key for one menu's tree (FNV-1a over the menu id). */
function menuTreeLockKey(menuId: string): bigint {
  let hash = 0xcbf29ce484222325n
  for (const byte of encoder.encode(`@openprim/menus:${menuId}`)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n)
  }
  return BigInt.asIntN(64, hash)
}

export async function withMenuTreeLock<T>(
  client: MenusDb,
  menuId: string,
  fn: (db: Querier<MenusSchema>) => Promise<T>,
): Promise<T> {
  const db = on(client)
  if (!supportsPostgresTransactions(db)) return fn(db)
  return db.transaction(
    (tx) => withAdvisoryLock(tx, menuTreeLockKey(menuId), () => fn(tx), 'postgres'),
    { isolationLevel: 'read committed' },
  )
}
