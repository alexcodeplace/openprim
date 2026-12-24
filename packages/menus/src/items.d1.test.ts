import { afterAll, beforeAll, expect, it } from 'vitest'
import { makeD1Harness } from './d1-harness.js'
import { isMenuNotFoundError } from './errors.js'
import { addMenuItem, moveMenuItem, removeMenuItem, reorderMenuItems } from './items.js'
import { createMenu, deleteMenu } from './menus.js'
import { pushSchema } from './migrate.js'
import { getMenuTree } from './read.js'

const admin = { userId: 'admin', capabilities: ['menus.manage'] }
const { db, teardown } = await makeD1Harness()
beforeAll(() => pushSchema(db))
afterAll(() => teardown())

const add = (menuId: string, label: string, parentId?: string) =>
  addMenuItem(db, admin, menuId, { parentId, label, target: { kind: 'url', url: `/${label}` } })
const labels = async (key: string) => (await getMenuTree(db, key))!.items.map(({ label, position }) => `${position}${label}`)

it('adds a relative link', async () => {
  const menu = await createMenu(db, admin, { key: 'primary', label: 'Primary' })
  const item = await add(menu.id, 'contact')
  expect(await getMenuTree(db, 'primary')).toMatchObject({ items: [{ id: item.id, label: 'contact', url: '/contact', position: 0 }] })
})

it('gives every item its own position when several are added at once', async () => {
  const menu = await createMenu(db, admin, { key: 'append', label: 'Append' })
  const added = await Promise.all(['a', 'b', 'c', 'd', 'e', 'f'].map((label) => add(menu.id, label)))
  expect(added.map(({ position }) => position).sort()).toEqual([0, 1, 2, 3, 4, 5])
  expect((await getMenuTree(db, 'append'))!.items.map(({ position }) => position)).toEqual([0, 1, 2, 3, 4, 5])
})

it('works from the items as they are when another edit comes in between', async () => {
  const menu = await createMenu(db, admin, { key: 'between', label: 'Between' })
  const a = await add(menu.id, 'a'), b = await add(menu.id, 'b'), c = await add(menu.id, 'c')
  await Promise.all([removeMenuItem(db, admin, a.id), moveMenuItem(db, admin, c.id, { newParentId: null, newPosition: 0 })])
  expect(await labels('between')).toEqual(['0c', '1b'])

  const orders = [[b.id, c.id], [c.id, b.id]]
  await Promise.all(orders.map((order) => reorderMenuItems(db, admin, menu.id, null, order)))
  expect([['0b', '1c'], ['0c', '1b']]).toContainEqual(await labels('between'))
})

it('moves a branch of more than a hundred items', async () => {
  const menu = await createMenu(db, admin, { key: 'large', label: 'Large' })
  const from = await add(menu.id, 'from'), to = await add(menu.id, 'to')
  for (let i = 0; i < 120; i++) await add(menu.id, `item${i}`, from.id)
  await moveMenuItem(db, admin, from.id, { newParentId: to.id, newPosition: 0 })
  const [root] = (await getMenuTree(db, 'large'))!.items
  expect(root).toMatchObject({ label: 'to', position: 0 })
  expect(root!.children[0]!.children.every(({ depth }) => depth === 2)).toBe(true)
  expect(root!.children[0]!.children).toHaveLength(120)
}, 120_000)

it('says that the menu is gone when it is deleted meanwhile', async () => {
  const menu = await createMenu(db, admin, { key: 'gone', label: 'Gone' })
  const results = await Promise.allSettled([deleteMenu(db, admin, menu.id), add(menu.id, 'late')])
  expect(await getMenuTree(db, 'gone')).toBeNull()
  for (const result of results) if (result.status === 'rejected') expect(isMenuNotFoundError(result.reason)).toBe(true)
})
