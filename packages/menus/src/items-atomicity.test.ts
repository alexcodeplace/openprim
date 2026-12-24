import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asc, eq, sql } from 'drizzle-orm'
import { makePgHarness } from './pg-harness.js'
import { menuItems, menusMigrationSql } from './schema.js'
import { createMenu, deleteMenu } from './menus.js'
import { addMenuItem, moveMenuItem, removeMenuItem, reorderMenuItems, updateMenuItem } from './items.js'
import { getMenuTree } from './read.js'
import { saveMenu } from './save.js'

const admin = { userId: 'admin', capabilities: ['menus.manage'] }
// poolMax > 1: concurrent calls get their own connections, so the pool does not serialize them.
const h = await makePgHarness({ poolMax: 4 })

beforeAll(async () => {
  for (const s of menusMigrationSql()
    .split(';')
    .map((x) => x.trim())
    .filter(Boolean)) {
    await h.db.execute(sql.raw(s))
  }
})
afterAll(async () => {
  await h.teardown()
})

async function addRoots(menuId: string, labels: string[]): Promise<string[]> {
  const ids: string[] = []
  for (const label of labels) {
    const item = await addMenuItem(h.db, admin, menuId, { label, target: { kind: 'url', url: `/${label}` } })
    ids.push(item.id)
  }
  return ids
}

async function positions(menuId: string): Promise<Record<string, number>> {
  const rows = await h.db
    .select({ id: menuItems.id, position: menuItems.position })
    .from(menuItems)
    .where(eq(menuItems.menuId, menuId))
    .orderBy(asc(menuItems.position))
  return Object.fromEntries(rows.map((r) => [r.id, r.position]))
}

/** Makes every UPDATE of `itemId` fail, as a crash or constraint error partway through would. */
async function failUpdatesOf<T>(itemId: string, fn: () => Promise<T>): Promise<T> {
  await h.db.execute(sql.raw(`
    CREATE OR REPLACE FUNCTION menus_test_fail_update() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'injected update failure'; END $$`))
  await h.db.execute(sql.raw(`
    CREATE TRIGGER menus_test_fail_update BEFORE UPDATE ON menu_items
    FOR EACH ROW WHEN (NEW.id = '${itemId}') EXECUTE FUNCTION menus_test_fail_update()`))
  try {
    return await fn()
  } finally {
    await h.db.execute(sql.raw('DROP TRIGGER menus_test_fail_update ON menu_items'))
  }
}

describe('sibling resequencing is atomic', () => {
  it('reorderMenuItems: when one item cannot be written, no position changes', async () => {
    const menu = await createMenu(h.db, admin, { key: 'atomic-reorder', label: 'Atomic reorder' })
    const [a, b, c] = await addRoots(menu.id, ['a', 'b', 'c'])
    const before = await positions(menu.id)
    expect(before).toEqual({ [a!]: 0, [b!]: 1, [c!]: 2 })

    await expect(
      failUpdatesOf(a!, () => reorderMenuItems(h.db, admin, menu.id, null, [c!, b!, a!])),
    ).rejects.toThrow()

    expect(await positions(menu.id)).toEqual(before)
  })

  it('moveMenuItem: when the item itself cannot be written, no position or parent changes', async () => {
    const menu = await createMenu(h.db, admin, { key: 'atomic-move', label: 'Atomic move' })
    const [a, b, c] = await addRoots(menu.id, ['a', 'b', 'c'])
    const before = await h.db.select().from(menuItems).where(eq(menuItems.menuId, menu.id))

    // Moving b under a renumbers the old siblings [a, c] (c: 2 -> 1) before it writes b.
    await expect(
      failUpdatesOf(b!, () => moveMenuItem(h.db, admin, b!, { newParentId: a!, newPosition: 0 })),
    ).rejects.toThrow()

    const after = await h.db.select().from(menuItems).where(eq(menuItems.menuId, menu.id))
    const shape = (rows: typeof before) =>
      Object.fromEntries(rows.map((r) => [r.id, { parentId: r.parentId, position: r.position, depth: r.depth }]))
    expect(shape(after)).toEqual(shape(before))
    expect(after.find((r) => r.id === c)?.position).toBe(2)
  })
})

describe('concurrent reorders', () => {
  it('two concurrent reorders of the same siblings end with positions 0..n-1, no gaps or duplicates', async () => {
    const menu = await createMenu(h.db, admin, { key: 'concurrent-reorder', label: 'Concurrent reorder' })
    const ids = await addRoots(menu.id, ['a', 'b', 'c', 'd', 'e', 'f'])
    const forward = [...ids]
    const backward = [...ids].reverse()

    for (let round = 0; round < 5; round++) {
      await Promise.all([
        reorderMenuItems(h.db, admin, menu.id, null, forward),
        reorderMenuItems(h.db, admin, menu.id, null, backward),
      ])
      const byId = await positions(menu.id)
      expect(Object.values(byId).sort((x, y) => x - y)).toEqual([0, 1, 2, 3, 4, 5])
      const order = Object.entries(byId)
        .sort(([, x], [, y]) => x - y)
        .map(([id]) => id)
      // One reorder wins whole; the result is never a mix of the two.
      expect([forward, backward]).toContainEqual(order)
    }
  })
})

it('keeps an edit of an item that arrives while the whole menu is being saved', async () => {
  const menu = await createMenu(h.db, admin, { key: 'save-and-edit', label: 'Save and edit' })
  const [id] = await addRoots(menu.id, ['a'])
  const edit = await h.db.transaction(async (tx) => {
    await saveMenu(tx, admin, { key: 'save-and-edit', items: [{ id, label: 'Saved', target: { kind: 'url', url: '/saved' } }] })
    const waiting = updateMenuItem(h.db, admin, id!, { openInNew: true })
    waiting.catch(() => undefined) // checked below
    await new Promise((resolve) => { setTimeout(resolve, 300) })
    return { waiting }
  })
  await edit.waiting
  expect((await getMenuTree(h.db, 'save-and-edit'))?.items).toMatchObject([{ id, label: 'Saved', url: '/saved', openInNew: true }])
})

it('allocates distinct positions when connections append siblings concurrently', async () => {
  const menu = await createMenu(h.db, admin, { key: 'concurrent-append', label: 'Concurrent append' })
  const labels = ['a', 'b', 'c', 'd', 'e', 'f']
  const results = await Promise.all(labels.map((label) =>
    addMenuItem(h.db, admin, menu.id, { label, target: { kind: 'url', url: `/${label}` } }),
  ))
  expect(results.map((item) => item.position).sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5])
  expect(Object.values(await positions(menu.id)).sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5])
})

it('refuses a client without transactions, and changes nothing', async () => {
  const queryOnly = new Proxy(h.db, {
    get: (target, property, receiver) => property === 'transaction' ? undefined : Reflect.get(target, property, receiver),
  })
  const menu = await createMenu(h.db, admin, { key: 'query-only', label: 'Query only' })
  const root = await addMenuItem(h.db, admin, menu.id, { label: 'Root', target: { kind: 'url', url: '/root' } })
  for (const change of [
    () => createMenu(queryOnly, admin, { key: 'other', label: 'Other' }),
    () => addMenuItem(queryOnly, admin, menu.id, { label: 'Leaf', target: { kind: 'url', url: '/leaf' } }),
    () => removeMenuItem(queryOnly, admin, root.id),
    () => deleteMenu(queryOnly, admin, menu.id),
  ]) await expect(change()).rejects.toThrow('neon(url, schema)')
  expect(await positions(menu.id)).toEqual({ [root.id]: 0 })
})

it('checks a position before it moves anything', async () => {
  const menu = await createMenu(h.db, admin, { key: 'wrong-position', label: 'Wrong position' })
  const root = await addMenuItem(h.db, admin, menu.id, { label: 'Root', target: { kind: 'url', url: '/root' } })
  const leaf = await addMenuItem(h.db, admin, menu.id, { label: 'Leaf', target: { kind: 'url', url: '/leaf' } })
  await expect(moveMenuItem(h.db, admin, leaf.id, { newParentId: root.id, newPosition: Number.NaN })).rejects.toMatchObject({ field: 'newPosition' })
  expect(await positions(menu.id)).toEqual({ [root.id]: 0, [leaf.id]: 1 })
})
