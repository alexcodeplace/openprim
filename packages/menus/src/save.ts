import { eq, sql, type SQL } from 'drizzle-orm'
import { assertCan, type Actor } from '@openprim/util/actor'
import { on, type MenusDb } from './db.js'
import { isMenuValidationError, MenuConflictError, MenuDepthExceededError, MenuLimitExceededError, MenuNotFoundError } from './errors.js'
import { targetColumns, validateTarget } from './items.js'
import { MAX_ITEMS_PER_MENU, MAX_MENU_DEPTH } from './limits.js'
import { insertMenu } from './menus.js'
import type { MenuTarget } from './model.js'
import { menuVersion, treeOf, type MenuTree } from './read.js'
import { menuItems, menus } from './schema.js'
import { changeMenu, type ChangeOptions, type ItemRecord } from './tree-change.js'

export interface MenuEntry {
  /** The id of an item that is in the menu already, to keep it. */
  id?: string
  label: string
  target: MenuTarget
  children?: readonly MenuEntry[]
}

export interface SaveMenuInput {
  key: string
  /** The name of the menu for its editors. Left out, it stays as it is. */
  label?: string
  /** All items, in their order. What is not here is removed. */
  items: readonly MenuEntry[]
}

export interface SaveMenuOptions extends ChangeOptions {
  /**
   * The `version` of the menu that the editor started from, or null when there was none. Saving fails with a
   * MenuConflictError when the menu is another one by now. Left out, it is not checked.
   */
  version?: string | null
}

/** Saves a whole menu, and creates it when there is none with this key. */
export async function saveMenu(db: MenusDb, actor: Actor, input: SaveMenuInput, options: SaveMenuOptions = {}): Promise<MenuTree> {
  assertCan(actor, 'menus.manage')
  const { key, label, items } = input, { version, onChange } = options
  const placed = placeItems(items, []) // so that a wrong item is refused before anything else
  const find = async () => (await on(db).select({ id: menus.id }).from(menus).where(eq(menus.key, key)).limit(1))[0]
  const found = await find()
  if (found ? version === null : typeof version === 'string') throw new MenuConflictError(key)

  if (found) {
    const menuId = found.id
    return changeMenu(db, actor, { menuId, onChange }, async ({ menu, items: current, q }) => {
      if (!menu) throw new MenuNotFoundError('menu', menuId)
      if (version !== undefined && await menuVersion(current) !== version) throw new MenuConflictError(key)
      const now = Date.now(), next = placeItems(items, current)
      return {
        action: 'menu.saved',
        writes: [
          q.delete(menuItems).where(eq(menuItems.menuId, menuId)),
          insertItems(menuId, next, now),
          q.update(menus).set({ label: label ?? undefined, updatedAtMs: now }).where(eq(menus.id, menuId)),
        ],
        // Not read again: in `together` on D1, it is saved only at the end.
        result: await treeOf({ ...menu, label: label ?? menu.label, updatedAtMs: now }, recordsOf(menuId, next, now)),
      }
    })
  }
  try {
    const now = Date.now()
    const menu = await insertMenu(db, actor, { key, label: label ?? key }, { onChange }, (menuId) => [insertItems(menuId, placed, now)])
    return await treeOf(menu, recordsOf(menu.id, placed, now))
  } catch (error) {
    // Somebody else created it at the same moment, so now there is one to save.
    if (isMenuValidationError(error) && await find()) return saveMenu(db, actor, input, options)
    throw error
  }
}

/** The items as they are in the database after `insertItems`. */
const recordsOf = (menuId: string, items: readonly PlacedItem[], now: number): ItemRecord[] =>
  items.map((item) => ({ ...item, menuId, openInNew: item.openInNew === '1', createdAtMs: item.createdAtMs ?? now, updatedAtMs: now }))

/** One value for all rows, because D1 takes a hundred per statement. */
function insertItems(menuId: string, items: readonly PlacedItem[], now: number): SQL {
  const rows = items.map((row) => [row.id, { ...row, createdAtMs: row.createdAtMs ?? now }])
  return sql`INSERT INTO menu_items (id, menu_id, parent_id, position, depth, label, target_kind, url, target_entity_type,
      target_entity_id, open_in_new, created_at_ms, updated_at_ms)
    SELECT value ->> 'id', ${menuId}, value ->> 'parentId', CAST(value ->> 'position' AS integer), CAST(value ->> 'depth' AS integer),
      value ->> 'label', value ->> 'targetKind', value ->> 'url', value ->> 'targetEntityType', value ->> 'targetEntityId',
      CAST(value ->> 'openInNew' AS boolean), CAST(value ->> 'createdAtMs' AS bigint), CAST(${String(now)} AS bigint)
    FROM json_each(${JSON.stringify(Object.fromEntries(rows))})`
}

type PlacedItem = Omit<ItemRecord, 'menuId' | 'openInNew' | 'createdAtMs' | 'updatedAtMs'> & { openInNew: '0' | '1'; createdAtMs?: number }

function placeItems(items: readonly MenuEntry[], current: readonly ItemRecord[]): PlacedItem[] {
  const known = new Map(current.map((row) => [row.id, row]))
  const placed: PlacedItem[] = []
  const place = (entries: readonly MenuEntry[], parentId: string | null, depth: number) => {
    if (entries.length > 0 && depth >= MAX_MENU_DEPTH) throw new MenuDepthExceededError(MAX_MENU_DEPTH)
    for (const [position, entry] of entries.entries()) {
      if (placed.length >= MAX_ITEMS_PER_MENU) throw new MenuLimitExceededError(MAX_ITEMS_PER_MENU)
      const target = { ...entry.target }
      validateTarget(target)
      const kept = entry.id === undefined ? undefined : known.get(entry.id)
      if (kept) known.delete(kept.id) // an id that is given twice is kept once
      const id = kept?.id ?? crypto.randomUUID()
      placed.push({
        id, parentId, position, depth, label: entry.label, ...targetColumns(target), openInNew: target.openInNew ? '1' : '0', createdAtMs: kept?.createdAtMs,
      })
      place(entry.children ?? [], id, depth + 1)
    }
  }
  place(items, null, 0)
  return placed
}
