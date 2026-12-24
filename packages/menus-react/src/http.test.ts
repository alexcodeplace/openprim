// @vitest-environment node
import { createD1Client } from '@openprim/db/sqlite/d1'
import { menusSchema, pushSchema, type MenuChange, type MenusDb } from '@openprim/menus'
import { handleMenus } from '@openprim/menus/http'
import { startD1 } from '@tooling/vitest-config/d1'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { httpMenus } from './http.js'

const SITE = 'https://app.example.com'
const changes: MenuChange[] = []
let db: MenusDb, stop: () => Promise<void>
let user: { userId: string; capabilities: string[] } | null

beforeAll(async () => {
  const started = await startD1()
  stop = started.stop
  db = createD1Client(started.binding as Parameters<typeof createD1Client>[0], { schema: menusSchema })
  await pushSchema(db)
}, 120_000)
afterAll(() => stop?.())
beforeEach(() => {
  user = { userId: 'eve', capabilities: ['menus.manage'] }
  // A browser adds the address of the page to a relative one, and its origin to a change.
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    if (init.method === 'POST') headers.set('origin', SITE)
    return handleMenus(new Request(new URL(url, SITE), { ...init, headers }), { db, origin: SITE, actor: () => user, onChange: (change) => { changes.push(change); return [] } })
  })
})
afterEach(() => vi.unstubAllGlobals())
const client = httpMenus('/api/admin/menus')

it('build, change and delete a menu', async () => {
  const menu = await client.createMenu({ key: 'main', label: 'Main' })
  expect(await client.updateMenu(menu.id, { label: 'Main menu' })).toMatchObject({ id: menu.id, label: 'Main menu' })
  expect(await client.listMenus()).toMatchObject([{ key: 'main', label: 'Main menu' }])

  const shop = await client.addItem(menu.id, { label: 'Shop', target: { kind: 'url', url: '/shop', openInNew: true } })
  const help = await client.addItem(menu.id, { label: 'Help', target: { kind: 'url', url: 'https://help.example.com' }, parentId: null })
  const table = await client.addItem(menu.id, { label: 'Tables', target: { kind: 'entity', entityType: 'category', entityId: 'tables' }, parentId: shop.id })
  expect(shop.openInNew).toBe(true)
  await client.updateItem(help.id, { label: 'Get help' })
  await client.reorder(menu.id, null, [help.id, shop.id])
  await client.moveItem(table.id, { newParentId: help.id, newPosition: 0 })
  expect(await client.getMenuTree('main')).toMatchObject({
    menu: { key: 'main' }, items: [{ label: 'Get help', children: [{ label: 'Tables', targetEntityId: 'tables' }] }, { label: 'Shop', children: [] }],
  })
  await client.removeItem(shop.id)
  await client.deleteMenu(menu.id)
  expect(await client.getMenuTree('main')).toBeNull()
  expect(changes.every(({ userId }) => userId === 'eve')).toBe(true)
  expect(changes.map(({ action }) => action)).toEqual([
    'menu.created', 'menu.updated', 'item.added', 'item.added', 'item.added', 'item.updated', 'items.reordered', 'item.moved', 'item.removed', 'menu.removed',
  ])
})

it('say what was wrong', async () => {
  await expect(client.createMenu({ key: 'Not a key', label: 'x' })).rejects.toMatchObject({ code: 'MENU_VALIDATION', status: 422, fields: [{ field: 'key', message: expect.stringContaining('short name') }] })
  await expect(client.deleteMenu('nothing')).rejects.toMatchObject({ code: 'MENU_NOT_FOUND', status: 404 })
  const { id } = await client.createMenu({ key: 'footer', label: 'Footer' })
  await expect(client.addItem(id, { label: 'x', target: { kind: 'url', url: 'javascript:alert(1)' } })).rejects.toMatchObject({ code: 'MENU_URL_NOT_ALLOWED', fields: [{ field: 'url' }] })
  await expect(client.addItem(id, { label: 'x', target: { kind: 'entity', entityType: 'post' } as never })).rejects.toMatchObject({ code: 'INVALID_INPUT', fields: [{ field: 'target.entityId' }] })
})

it('need the right, also for reading', async () => {
  user = { userId: 'bob', capabilities: ['menus.other'] }
  for (const ask of [() => client.listMenus(), () => client.getMenuTree('main'), () => client.createMenu({ key: 'mine', label: 'x' })]) await expect(ask()).rejects.toMatchObject({ code: 'PERMISSION_DENIED', status: 403 })
  user = null
  await expect(client.listMenus()).rejects.toMatchObject({ code: 'INVALID_SESSION', status: 401 })
})
