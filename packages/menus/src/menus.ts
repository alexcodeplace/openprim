import { eq, type SQLWrapper } from 'drizzle-orm'
import { isD1BatchError } from '@openprim/db/sqlite/d1'
import { assertCan, type Actor } from '@openprim/util/actor'
import { on, type MenusDb } from './db.js'
import { MenuNotFoundError, MenuValidationError } from './errors.js'
import type { MenuRow } from './model.js'
import { rowToMenu } from './read.js'
import { MENU_KEY_RE, menus } from './schema.js'
import { changeMenu, type ChangeOptions } from './tree-change.js'

export async function createMenu(db: MenusDb, actor: Actor, input: { key: string; label: string }, options: ChangeOptions = {}): Promise<MenuRow> {
  return insertMenu(db, actor, input, options)
}

/** `itemsOf` gives the queries that save the items of the new menu. */
export async function insertMenu(
  db: MenusDb,
  actor: Actor,
  { key, label }: { key: string; label: string },
  { onChange }: ChangeOptions,
  itemsOf: (menuId: string) => readonly SQLWrapper[] = () => [],
): Promise<MenuRow> {
  assertCan(actor, 'menus.manage')
  // The key is in an index, and PostgreSQL has no room there for a very long one.
  if (key.length > 200 || !MENU_KEY_RE.test(key)) throw new MenuValidationError('key', 'invalid menu key')
  const now = Date.now(), row = { id: crypto.randomUUID(), key, label, createdAtMs: now, updatedAtMs: now }
  const isTaken = async (q: ReturnType<typeof on>) => (await q.select({ id: menus.id }).from(menus).where(eq(menus.key, key)).limit(1)).length > 0
  try {
    return await changeMenu(db, actor, { menuId: row.id, lock: `key:${key}`, onChange }, async ({ q }) => {
      if (await isTaken(q)) throw keyTaken()
      return { action: 'menu.created', writes: [q.insert(menus).values(row), ...itemsOf(row.id)], result: row }
    })
  } catch (error) {
    // A query of `onChange` can be a duplicate too, and that is another error.
    if (isDuplicate(error) && await isTaken(on(db))) throw keyTaken()
    throw error
  }
}

export async function updateMenu(db: MenusDb, actor: Actor, menuId: string, patch: { label?: string }, { onChange }: ChangeOptions = {}): Promise<MenuRow> {
  assertCan(actor, 'menus.manage')
  return changeMenu(db, actor, { menuId, onChange }, ({ menu, q }) => {
    if (!menu) throw new MenuNotFoundError('menu', menuId)
    // Only what is in the patch, so that it can't undo the change of somebody else.
    const values = { ...(patch.label === undefined ? {} : { label: patch.label }), updatedAtMs: Date.now() }
    return { action: 'menu.updated', writes: [q.update(menus).set(values).where(eq(menus.id, menuId))], result: rowToMenu({ ...menu, ...values }) }
  })
}

/** Deletes the menu with all of its items. */
export async function deleteMenu(db: MenusDb, actor: Actor, menuId: string, { onChange }: ChangeOptions = {}): Promise<void> {
  assertCan(actor, 'menus.manage')
  await changeMenu(db, actor, { menuId, onChange }, ({ menu, q }) => {
    if (!menu) throw new MenuNotFoundError('menu', menuId)
    return { action: 'menu.removed', writes: [q.delete(menus).where(eq(menus.id, menuId))], result: undefined }
  })
}

const keyTaken = () => new MenuValidationError('key', 'menu key already exists')

/** On D1 two calls can create the same menu at the same moment, and the second one hits the unique key. */
function isDuplicate(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  if (isD1BatchError(error)) return error.detail.includes('UNIQUE constraint failed: menus.key')
  return ('code' in error && error.code === '23505') || ('cause' in error && isDuplicate(error.cause))
}
