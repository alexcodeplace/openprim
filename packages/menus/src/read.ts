import { asc, eq } from 'drizzle-orm'
import { on, type MenusDb } from './db.js'
import type { MenuItemNode, MenuItemRow, MenuRow } from './model.js'
import { menuItems, menus } from './schema.js'

/**
 * Menu metadata plus nested item nodes returned by {@link getMenuTree}.
 *
 * @remarks Entity targets in `items` are unresolved and not visibility-filtered;
 * the caller MUST resolve each entity target through its own visibility/authorization
 * filter at render time and drop anything not publicly visible before end-user exposure —
 * see {@link getMenuTree}.
 */
export type MenuTree = {
  menu: MenuRow
  items: MenuItemNode[]
  /** Changes when an item changes. Give it to `saveMenu`, so that nobody overwrites the changes of somebody else. */
  version?: string
}

export async function menuVersion(items: readonly (typeof menuItems.$inferSelect)[]): Promise<string> {
  const rows = items.map((row) => JSON.stringify([
    row.id, row.parentId, row.position, row.label, row.targetKind, row.url, row.targetEntityType, row.targetEntityId, Boolean(row.openInNew),
  ])).sort()
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rows.join('\n')))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function rowToMenu(row: typeof menus.$inferSelect): MenuRow {
  return {
    id: row.id,
    key: row.key,
    label: row.label,
    createdAtMs: row.createdAtMs,
    updatedAtMs: row.updatedAtMs,
  }
}

export function rowToItem(row: typeof menuItems.$inferSelect): MenuItemRow {
  return {
    id: row.id,
    menuId: row.menuId,
    parentId: row.parentId,
    position: row.position,
    depth: row.depth,
    label: row.label,
    targetKind: row.targetKind as 'url' | 'entity',
    url: row.url,
    targetEntityType: row.targetEntityType,
    targetEntityId: row.targetEntityId,
    openInNew: Boolean(row.openInNew), // D1 stores 0 and 1
    createdAtMs: row.createdAtMs,
    updatedAtMs: row.updatedAtMs,
  }
}

function buildChildren(
  rows: MenuItemRow[],
  parentId: string,
  visited: Set<string>,
): MenuItemNode[] {
  const nodes: MenuItemNode[] = []
  for (const row of rows.filter((r) => r.parentId === parentId).sort((a, b) => a.position - b.position)) {
    if (visited.has(row.id)) continue
    visited.add(row.id)
    nodes.push({
      ...row,
      children: buildChildren(rows, row.id, visited),
    })
  }
  return nodes
}

function assembleTree(rows: MenuItemRow[]): MenuItemNode[] {
  const visited = new Set<string>()
  const itemIds = new Set(rows.map((r) => r.id))
  const roots = rows
    .filter((r) => r.parentId === null || !itemIds.has(r.parentId))
    .sort((a, b) => a.position - b.position)

  const tree: MenuItemNode[] = []
  for (const root of roots) {
    if (visited.has(root.id)) continue
    visited.add(root.id)
    tree.push({
      ...root,
      children: buildChildren(rows, root.id, visited),
    })
  }

  for (const row of rows.sort((a, b) => a.position - b.position)) {
    if (visited.has(row.id)) continue
    visited.add(row.id)
    tree.push({
      ...row,
      children: buildChildren(rows, row.id, visited),
    })
  }

  return tree.sort((a, b) => a.position - b.position)
}

export async function listMenus(db: MenusDb): Promise<MenuRow[]> {
  const rows = await on(db).select().from(menus).orderBy(asc(menus.key))
  return rows.map(rowToMenu)
}

export async function treeOf(menu: typeof menus.$inferSelect, rows: readonly (typeof menuItems.$inferSelect)[]): Promise<MenuTree> {
  return { menu: rowToMenu(menu), items: assembleTree(rows.map(rowToItem)), version: await menuVersion(rows) }
}

/**
 * Load a menu and its item tree by stable key. Returns null when the key is missing.
 *
 * Returns UNRESOLVED opaque targets exactly as stored — entity targets are NOT
 * visibility-filtered; this core never resolves entity ids and cannot know whether
 * a target points at a draft, private, or trashed entity. The caller MUST resolve
 * each entity target through its own visibility/authorization filter at render time
 * and drop anything not publicly visible before exposing the tree to an end user.
 */
export async function getMenuTree(db: MenusDb, key: string): Promise<MenuTree | null> {
  const [menu] = await on(db).select().from(menus).where(eq(menus.key, key)).limit(1)
  if (!menu) return null
  const rows = await on(db)
    .select()
    .from(menuItems)
    .where(eq(menuItems.menuId, menu.id))
    .orderBy(asc(menuItems.position))
  return treeOf(menu, rows)
}
