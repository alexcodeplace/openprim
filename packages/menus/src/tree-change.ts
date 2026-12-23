import { asc, eq, sql, type SQLWrapper } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { isD1Client } from '@openprim/db/locking'
import { isD1BatchError } from '@openprim/db/sqlite/d1'
import { on, type MenusDb } from './db.js'
import { menuItems, type MenusSchema } from './schema.js'
import { withMenuTreeLock } from './tree-lock.js'

export type ItemRecord = typeof menuItems.$inferSelect

export interface TreeChange<T> {
  /** Queries that have not run yet, in the order in which they have to run. */
  writes: readonly SQLWrapper[]
  result: T
}

/** Works out a change from all items of the menu, sorted by position. It only reads: D1 can ask for it more than once. */
type Plan<T> = (items: readonly ItemRecord[], q: Querier<MenusSchema>) => TreeChange<T> | Promise<TreeChange<T>>

const D1_ATTEMPTS = 10

/**
 * Changes the items of one menu as a whole, from a state that nobody else changes meanwhile. PostgreSQL holds a lock on the
 * menu. D1 has no locks: the batch with the changes first checks that the items are still the ones we read, and if not,
 * nothing is written and we start again.
 */
export async function changeMenuTree<T>(db: MenusDb, menuId: string, plan: Plan<T>): Promise<T> {
  const readItems = (q: Querier<MenusSchema>) =>
    q.select().from(menuItems).where(eq(menuItems.menuId, menuId)).orderBy(asc(menuItems.position))

  if (!isD1Client(db)) {
    return withMenuTreeLock(db, menuId, async (q) => {
      const { writes, result } = await plan(await readItems(q), q)
      for (const write of writes) await ('then' in write ? write : q.execute(write))
      return result
    })
  }

  for (let attempt = 1; ; attempt++) {
    const q = on(db)
    const items = await readItems(q)
    const { writes, result } = await plan(items, q)
    try {
      await db.batch([db.prepare(assertUnchanged(menuId, items)), ...writes.map((write) => db.prepare(write))])
      return result
    } catch (error) {
      const changed = isD1BatchError(error) && error.detail.includes('malformed JSON')
      if (!changed || attempt === D1_ATTEMPTS) throw error
    }
  }
}

/** Fails the whole batch, with the error of an invalid JSON text, when an item was added, removed or changed. */
function assertUnchanged(menuId: string, items: readonly ItemRecord[]): SQLWrapper {
  const places = items.map(({ id, parentId, position, depth, updatedAtMs }) => [id, JSON.stringify([parentId, position, depth, updatedAtMs])])
  const seen = JSON.stringify(Object.fromEntries(places))
  return sql`SELECT CASE WHEN
    (SELECT count(*) FROM menu_items WHERE menu_id = ${menuId}) = ${items.length}
    AND (SELECT count(*) FROM menu_items AS item JOIN json_each(${seen}) AS seen ON seen.key = item.id
      WHERE item.menu_id = ${menuId} AND seen.value = json_array(item.parent_id, item.position, item.depth, item.updated_at_ms)) = ${items.length}
    THEN 1 ELSE json_extract('not-json', '$') END AS ok`
}
