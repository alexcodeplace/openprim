import { eq } from 'drizzle-orm'
import { isD1BatchError } from '@openprim/db/sqlite/d1'
import { assertCan, type Actor } from '@openprim/util/actor'
import type { MenusDb } from './db.js'
import { MenuNotFoundError, MenuValidationError } from './errors.js'
import type { MenuRow } from './model.js'
import { rowToMenu } from './read.js'
import { MENU_KEY_RE, menus } from './schema.js'
import { changeMenu, type ChangeOptions } from './tree-change.js'

export async function createMenu(db: MenusDb, actor: Actor, input: { key: string; label: string }, { onChange }: ChangeOptions = {}): Promise<MenuRow> {
  assertCan(actor, 'menus.manage')
  const { key, label } = input
  if (!MENU_KEY_RE.test(key)) throw new MenuValidationError('key', 'invalid menu key')
  const now = Date.now(), row = { id: crypto.randomUUID(), key, label, createdAtMs: now, updatedAtMs: now }
  try {
    return await changeMenu(db, actor, { menuId: row.id, lock: `key:${key}`, onChange }, async ({ q }) => {
      const taken = await q.select({ id: menus.id }).from(menus).where(eq(menus.key, key)).limit(1)
      if (taken.length > 0) throw keyTaken()
      return { action: 'menu.created', writes: [q.insert(menus).values(row)], result: row }
    })
  } catch (error) {
    if (isDuplicate(error)) throw keyTaken()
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
