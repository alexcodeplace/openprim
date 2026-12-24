import { asc, eq, sql, type SQLWrapper } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { isD1Client } from '@openprim/db/locking'
import { isD1BatchError } from '@openprim/db/sqlite/d1'
import type { Actor } from '@openprim/util/actor'
import { on, type MenusDb } from './db.js'
import { menuItems, menus, type MenusSchema } from './schema.js'
import { withMenuLock } from './tree-lock.js'

export type ItemRecord = typeof menuItems.$inferSelect

export interface MenuChange {
  /** `menu.created` is also a new menu of `saveMenu`, with all of its items. */
  readonly action: 'menu.created' | 'menu.updated' | 'menu.saved' | 'menu.removed' | 'item.added' | 'item.updated' | 'item.moved' | 'item.removed' | 'items.reordered'
  readonly menuId: string
  /** Only when it is about one item. */
  readonly itemId?: string
  readonly userId: string
  readonly at: Date
}

export interface ChangeOptions {
  /**
   * Returns queries of yours, for example for an audit log. They are saved together with the change, or not at all. Do nothing else
   * in it: D1 asks again when somebody else was faster.
   */
  onChange?(change: MenuChange): readonly SQLWrapper[]
}

/** What is there now. `menu` is undefined when there is none with this id. */
interface Current {
  readonly menu: typeof menus.$inferSelect | undefined
  /** All items of the menu, sorted by position. */
  readonly items: readonly ItemRecord[]
  readonly q: Querier<MenusSchema>
}

interface Planned<T> extends Pick<MenuChange, 'action' | 'itemId'> {
  /** Queries that have not run yet, in the order in which they have to run. */
  readonly writes: readonly SQLWrapper[]
  readonly result: T
}

const D1_ATTEMPTS = 10

/**
 * Changes one menu as a whole, from a state that nobody else changes meanwhile. The plan only reads: D1 can ask for it more than
 * once. PostgreSQL holds a lock on the menu. D1 has no locks: the batch with the changes first checks that everything is still as
 * we read it, and if not, nothing is written and we start again.
 */
export async function changeMenu<T>(
  db: MenusDb,
  actor: Actor,
  { menuId, lock = menuId, onChange }: ChangeOptions & { menuId: string; lock?: string },
  plan: (current: Current) => Planned<T> | Promise<Planned<T>>,
): Promise<T> {
  const read = async (q: Querier<MenusSchema>) => {
    const [menu] = await q.select().from(menus).where(eq(menus.id, menuId)).limit(1)
    const items = menu ? await q.select().from(menuItems).where(eq(menuItems.menuId, menuId)).orderBy(asc(menuItems.position)) : []
    const { writes, result, action, itemId } = await plan({ menu, items, q })
    const more = onChange?.({ action, menuId, ...(itemId === undefined ? {} : { itemId }), userId: actor.userId, at: new Date() }) ?? []
    return { menu, items, result, writes: [...writes, ...more] }
  }

  if (!isD1Client(db)) {
    return withMenuLock(db, lock, async (q) => {
      const { writes, result } = await read(q)
      // With `execute`, a query that was built with another client runs in this transaction too.
      for (const write of writes) await q.execute(write)
      return result
    })
  }

  for (let attempt = 1; ; attempt++) {
    const { menu, items, writes, result } = await read(on(db))
    try {
      await db.batch([db.prepare(assertUnchanged(menuId, menu !== undefined, items)), ...writes.map((write) => db.prepare(write))])
      return result
    } catch (error) {
      const changed = isD1BatchError(error) && error.detail.includes('malformed JSON')
      if (!changed || attempt === D1_ATTEMPTS) throw error
    }
  }
}

/** Fails the whole batch, with the error of an invalid JSON text, when the menu is gone or an item was added, removed or changed. */
function assertUnchanged(menuId: string, exists: boolean, items: readonly ItemRecord[]): SQLWrapper {
  const places = items.map(({ id, parentId, position, depth, updatedAtMs }) => [id, JSON.stringify([parentId, position, depth, updatedAtMs])])
  const seen = JSON.stringify(Object.fromEntries(places))
  return sql`SELECT CASE WHEN
    (SELECT count(*) FROM menus WHERE id = ${menuId}) = ${Number(exists)}
    AND (SELECT count(*) FROM menu_items WHERE menu_id = ${menuId}) = ${items.length}
    AND (SELECT count(*) FROM menu_items AS item JOIN json_each(${seen}) AS seen ON seen.key = item.id
      WHERE item.menu_id = ${menuId} AND seen.value = json_array(item.parent_id, item.position, item.depth, item.updated_at_ms)) = ${items.length}
    THEN 1 ELSE json_extract('not-json', '$') END AS ok`
}
