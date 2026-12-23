import { eq } from 'drizzle-orm'
import type { Actor } from './authz.js'
import { assertCanManageMenus } from './authz.js'
import { on, type MenusDb } from './db.js'
import { MenuNotFoundError, MenuValidationError } from './errors.js'
import type { MenuRow } from './model.js'
import { MENU_KEY_RE, menus } from './schema.js'
import { withMenuTreeLock } from './tree-lock.js'

function nowMs(): number {
  return Date.now()
}

function newId(): string {
  return crypto.randomUUID()
}

function rowToMenu(row: typeof menus.$inferSelect): MenuRow {
  return {
    id: row.id,
    key: row.key,
    label: row.label,
    createdAtMs: row.createdAtMs,
    updatedAtMs: row.updatedAtMs,
  }
}

function validateMenuKey(key: string): void {
  if (!MENU_KEY_RE.test(key)) throw new MenuValidationError('key', 'invalid menu key')
}

export async function createMenu(
  db: MenusDb,
  actor: Actor,
  input: { key: string; label: string },
): Promise<MenuRow> {
  assertCanManageMenus(actor)
  validateMenuKey(input.key)
  const existing = await on(db).select().from(menus).where(eq(menus.key, input.key)).limit(1)
  if (existing.length > 0) throw new MenuValidationError('key', 'menu key already exists')
  const ts = nowMs()
  const row = {
    id: newId(),
    key: input.key,
    label: input.label,
    createdAtMs: ts,
    updatedAtMs: ts,
  }
  await on(db).insert(menus).values(row)
  return rowToMenu(row)
}

export async function updateMenu(
  db: MenusDb,
  actor: Actor,
  menuId: string,
  patch: { label?: string },
): Promise<MenuRow> {
  assertCanManageMenus(actor)
  const [existing] = await on(db).select().from(menus).where(eq(menus.id, menuId)).limit(1)
  if (!existing) throw new MenuNotFoundError('menu', menuId)
  const updatedAtMs = nowMs()
  const next = {
    label: patch.label ?? existing.label,
    updatedAtMs,
  }
  await on(db).update(menus).set(next).where(eq(menus.id, menuId))
  return rowToMenu({ ...existing, ...next })
}

export async function deleteMenu(db: MenusDb, actor: Actor, menuId: string): Promise<void> {
  assertCanManageMenus(actor)
  await withMenuTreeLock(db, menuId, async (q) => {
    const [existing] = await q.select().from(menus).where(eq(menus.id, menuId)).limit(1)
    if (!existing) throw new MenuNotFoundError('menu', menuId)
    await q.delete(menus).where(eq(menus.id, menuId))
  })
}
