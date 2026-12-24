import { eq, sql } from 'drizzle-orm'
import type { Actor } from './authz.js'
import { assertCanManageMenus } from './authz.js'
import { on, type MenusDb } from './db.js'
import { isMenuValidationError, MenuConflictError, MenuDepthExceededError, MenuLimitExceededError, MenuNotFoundError } from './errors.js'
import { isForeignKeyViolation, targetColumns, validateTarget } from './items.js'
import { MAX_ITEMS_PER_MENU, MAX_MENU_DEPTH } from './limits.js'
import { createMenu } from './menus.js'
import type { MenuTarget } from './model.js'
import { getMenuTree, menuVersion, type MenuTree } from './read.js'
import { menuItems, menus } from './schema.js'
import { changeMenuTree, type ItemRecord } from './tree-change.js'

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

export interface SaveMenuOptions {
  /**
   * The `version` of the menu that the editor started from, or null when there was none. Saving fails with a
   * MenuConflictError when the menu is another one by now. Left out, it is not checked.
   */
  version?: string | null
}

/** Saves a whole menu, and creates it when there is none with this key. */
export async function saveMenu(db: MenusDb, actor: Actor, input: SaveMenuInput, options: SaveMenuOptions = {}): Promise<MenuTree> {
  assertCanManageMenus(actor)
  const { key, label, items } = input, { version } = options
  placeItems(items, []) // so that a wrong item does not leave an empty menu behind

  const menuId = await findOrCreate(db, actor, input, version)
  try {
    await changeMenuTree(db, menuId, async (current, q) => {
      const changed = version === null ? current.length > 0 : version !== undefined && await menuVersion(current) !== version
      if (changed) throw new MenuConflictError(key)
      const now = Date.now()
      const rows = placeItems(items, current).map((row) => ({ ...row, createdAtMs: row.createdAtMs ?? now }))
      return {
        writes: [
          q.delete(menuItems).where(eq(menuItems.menuId, menuId)),
          // One value for all rows, because D1 takes a hundred per statement.
          sql`INSERT INTO menu_items (id, menu_id, parent_id, position, depth, label, target_kind, url, target_entity_type,
              target_entity_id, open_in_new, created_at_ms, updated_at_ms)
            SELECT value ->> 'id', ${menuId}, value ->> 'parentId', CAST(value ->> 'position' AS integer), CAST(value ->> 'depth' AS integer),
              value ->> 'label', value ->> 'targetKind', value ->> 'url', value ->> 'targetEntityType', value ->> 'targetEntityId',
              CAST(value ->> 'openInNew' AS boolean), CAST(value ->> 'createdAtMs' AS bigint), CAST(${String(now)} AS bigint)
            FROM json_each(${JSON.stringify(Object.fromEntries(rows.map((row) => [row.id, row])))})`,
          q.update(menus).set({ label: label ?? undefined, updatedAtMs: now }).where(eq(menus.id, menuId)),
        ],
        result: undefined,
      }
    })
  } catch (error) {
    if (isForeignKeyViolation(error)) throw new MenuNotFoundError('menu', menuId)
    throw error
  }
  const saved = await getMenuTree(db, key)
  if (!saved) throw new MenuNotFoundError('menu', menuId)
  return saved
}

async function findOrCreate(db: MenusDb, actor: Actor, { key, label }: SaveMenuInput, version: string | null | undefined): Promise<string> {
  const find = async () => (await on(db).select({ id: menus.id }).from(menus).where(eq(menus.key, key)).limit(1))[0]
  const found = await find()
  if (found ? version === null : typeof version === 'string') throw new MenuConflictError(key)
  if (found) return found.id
  try {
    return (await createMenu(db, actor, { key, label: label ?? key })).id
  } catch (error) {
    const other = isMenuValidationError(error) ? await find() : undefined
    if (!other) throw error
    // Somebody else created it at the same moment.
    if (version === null) throw new MenuConflictError(key)
    return other.id
  }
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
