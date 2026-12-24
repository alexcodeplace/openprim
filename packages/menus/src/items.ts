import { and, eq, sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { assertCan, type Actor } from '@openprim/util/actor'
import { on, type MenusDb } from './db.js'
import {
  MenuCycleError,
  MenuDepthExceededError,
  MenuLimitExceededError,
  MenuNotFoundError,
  MenuValidationError,
} from './errors.js'
import { MAX_ITEMS_PER_MENU, MAX_MENU_DEPTH } from './limits.js'
import type { MenuItemRow, MenuTarget } from './model.js'
import { rowToItem } from './read.js'
import { menuItems, type MenusSchema } from './schema.js'
import { changeMenu, type ChangeOptions, type ItemRecord } from './tree-change.js'
import { assertAllowedMenuUrl } from './url-scheme.js'

function nowMs(): number {
  return Date.now()
}

function newId(): string {
  return crypto.randomUUID()
}

export function validateTarget(target: MenuTarget): void {
  if (target.kind === 'url') {
    if (!target.url) throw new MenuValidationError('url', 'url target requires url')
    target.url = assertAllowedMenuUrl(target.url)
    return
  }
  if (!target.entityType || !target.entityId) {
    throw new MenuValidationError('target', 'entity target requires entityType and entityId')
  }
}

export function targetColumns(target: MenuTarget) {
  if (target.kind === 'url') {
    const url = assertAllowedMenuUrl(target.url!)
    return {
      targetKind: 'url' as const,
      url,
      targetEntityType: null,
      targetEntityId: null,
    }
  }
  return {
    targetKind: 'entity' as const,
    url: null,
    targetEntityType: target.entityType,
    targetEntityId: target.entityId,
  }
}

async function getItem(db: MenusDb, itemId: string): Promise<ItemRecord> {
  const [row] = await on(db).select().from(menuItems).where(eq(menuItems.id, itemId)).limit(1)
  if (!row) throw new MenuNotFoundError('item', itemId)
  return row
}

function findItem(items: readonly ItemRecord[], itemId: string): ItemRecord {
  const item = items.find(({ id }) => id === itemId)
  if (!item) throw new MenuNotFoundError('item', itemId)
  return item
}

function childIds(items: readonly ItemRecord[], parentId: string | null): string[] {
  return items.filter((item) => item.parentId === parentId).map(({ id }) => id)
}

/** The items under one item: its children, then their children, and so on. */
function levelsUnder(items: readonly ItemRecord[], itemId: string): string[][] {
  const levels: string[][] = []
  const left = new Set(items)
  for (let parents = [itemId]; ;) {
    const level = [...left].filter(({ parentId }) => parentId !== null && parents.includes(parentId))
    if (level.length === 0) return levels
    for (const item of level) left.delete(item)
    parents = level.map(({ id }) => id)
    levels.push(parents)
  }
}

/** One query and one bound value for any number of items, because D1 takes a hundred values per statement. */
function setNumbers(q: Querier<MenusSchema>, menuId: string, column: 'position' | 'depth', numbers: [id: string, number: number][]) {
  const byId = JSON.stringify(Object.fromEntries(numbers))
  const number = sql`(SELECT CAST(CAST(value AS text) AS integer) FROM json_each(${byId}) WHERE key = ${menuItems.id})`
  return q
    .update(menuItems)
    .set({ ...(column === 'position' ? { position: number } : { depth: number }), updatedAtMs: nowMs() })
    .where(and(eq(menuItems.menuId, menuId), sql`${menuItems.id} IN (SELECT key FROM json_each(${byId}))`))
}

function setPositions(q: Querier<MenusSchema>, menuId: string, orderedIds: readonly string[]) {
  return setNumbers(q, menuId, 'position', orderedIds.map((id, position) => [id, position]))
}

export async function addMenuItem(
  db: MenusDb,
  actor: Actor,
  menuId: string,
  input: { parentId?: string; label: string; target: MenuTarget },
  { onChange }: ChangeOptions = {},
): Promise<MenuItemRow> {
  assertCan(actor, 'menus.manage')
  validateTarget(input.target)
  return changeMenu(db, actor, { menuId, onChange }, ({ menu, items, q }) => {
    if (!menu) throw new MenuNotFoundError('menu', menuId)
    if (items.length >= MAX_ITEMS_PER_MENU) throw new MenuLimitExceededError(MAX_ITEMS_PER_MENU)

    const parentId = input.parentId ?? null
    const depth = parentId === null ? 0 : findItem(items, parentId).depth + 1
    if (depth >= MAX_MENU_DEPTH) throw new MenuDepthExceededError(MAX_MENU_DEPTH)

    const ts = nowMs()
    const row = {
      id: newId(),
      menuId,
      parentId,
      position: childIds(items, parentId).length,
      depth,
      label: input.label,
      ...targetColumns(input.target),
      openInNew: input.target.openInNew ?? false,
      createdAtMs: ts,
      updatedAtMs: ts,
    }
    return { action: 'item.added', itemId: row.id, writes: [q.insert(menuItems).values(row)], result: rowToItem(row) }
  })
}

/** Changes what is in the patch. The rest of the item stays. */
export async function updateMenuItem(
  db: MenusDb,
  actor: Actor,
  itemId: string,
  patch: { label?: string; target?: MenuTarget; openInNew?: boolean },
  { onChange }: ChangeOptions = {},
): Promise<MenuItemRow> {
  assertCan(actor, 'menus.manage')
  const { target } = patch
  if (target) validateTarget(target)
  const { menuId } = await getItem(db, itemId)
  return changeMenu(db, actor, { menuId, onChange }, ({ items, q }) => {
    const item = findItem(items, itemId)
    const openInNew = target?.openInNew ?? patch.openInNew
    const values = {
      ...(patch.label === undefined ? {} : { label: patch.label }),
      ...(target ? targetColumns(target) : {}),
      ...(openInNew === undefined ? {} : { openInNew }),
      updatedAtMs: Math.max(nowMs(), item.updatedAtMs + 1), // so that everybody who read it before notices
    }
    return { action: 'item.updated', itemId, writes: [q.update(menuItems).set(values).where(eq(menuItems.id, itemId))], result: rowToItem({ ...item, ...values }) }
  })
}

export async function removeMenuItem(db: MenusDb, actor: Actor, itemId: string, { onChange }: ChangeOptions = {}): Promise<void> {
  assertCan(actor, 'menus.manage')
  const { menuId } = await getItem(db, itemId)
  await changeMenu(db, actor, { menuId, onChange }, ({ items, q }) => {
    const { parentId } = findItem(items, itemId)
    const siblings = childIds(items, parentId).filter((id) => id !== itemId)
    return {
      action: 'item.removed',
      itemId,
      writes: [q.delete(menuItems).where(eq(menuItems.id, itemId)), setPositions(q, menuId, siblings)],
      result: undefined,
    }
  })
}

export async function moveMenuItem(
  db: MenusDb,
  actor: Actor,
  itemId: string,
  input: { newParentId: string | null; newPosition: number },
  { onChange }: ChangeOptions = {},
): Promise<MenuItemRow> {
  assertCan(actor, 'menus.manage')
  const { newParentId, newPosition } = input
  if (!Number.isInteger(newPosition)) throw new MenuValidationError('newPosition', 'must be an integer')
  const { menuId } = await getItem(db, itemId)
  return changeMenu(db, actor, { menuId, onChange }, ({ items, q }) => {
    const item = findItem(items, itemId)
    const depth = newParentId === null ? 0 : findItem(items, newParentId).depth + 1
    const levels = levelsUnder(items, itemId)
    const under = levels.flat()
    if (newParentId !== null && (newParentId === itemId || under.includes(newParentId))) throw new MenuCycleError(itemId)
    if (depth + levels.length >= MAX_MENU_DEPTH) throw new MenuDepthExceededError(MAX_MENU_DEPTH)

    const oldSiblings = childIds(items, item.parentId).filter((id) => id !== itemId)
    const newSiblings = childIds(items, newParentId).filter((id) => id !== itemId)
    const position = Math.max(0, Math.min(newPosition, newSiblings.length))
    newSiblings.splice(position, 0, itemId)

    const place = { parentId: newParentId, depth, position, updatedAtMs: nowMs() }
    const writes = [
      setPositions(q, menuId, oldSiblings),
      setPositions(q, menuId, newSiblings),
      q.update(menuItems).set(place).where(eq(menuItems.id, itemId)),
      setNumbers(q, menuId, 'depth', levels.flatMap((ids, level) => ids.map((id): [string, number] => [id, depth + level + 1]))),
    ]
    return { action: 'item.moved', itemId, writes, result: rowToItem({ ...item, ...place }) }
  })
}

export async function reorderMenuItems(
  db: MenusDb,
  actor: Actor,
  menuId: string,
  parentId: string | null,
  orderedIds: string[],
  { onChange }: ChangeOptions = {},
): Promise<void> {
  assertCan(actor, 'menus.manage')
  await changeMenu(db, actor, { menuId, onChange }, ({ menu, items, q }) => {
    if (!menu) throw new MenuNotFoundError('menu', menuId)
    const siblings = new Set(childIds(items, parentId))
    if (orderedIds.length !== siblings.size || new Set(orderedIds).size !== orderedIds.length) {
      throw new MenuValidationError('orderedIds', 'must include every sibling exactly once')
    }
    if (!orderedIds.every((id) => siblings.has(id))) throw new MenuValidationError('orderedIds', 'unknown sibling id')
    return { action: 'items.reordered', writes: [setPositions(q, menuId, orderedIds)], result: undefined }
  })
}
