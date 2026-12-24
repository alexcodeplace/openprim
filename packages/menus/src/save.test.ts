import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bothDatabases } from './d1-harness.js'
import { isMenuAuthorizationError, isMenuDepthExceededError, isMenuLimitExceededError, isMenuUrlSchemeError } from './errors.js'
import { updateMenuItem } from './items.js'
import { menuLinks } from './links.js'
import { updateMenu } from './menus.js'
import { pushSchema } from './migrate.js'
import { getMenuTree } from './read.js'
import { saveMenu, type MenuEntry } from './save.js'

const admin = { id: 'admin', canManageMenus: true }
const link = (label: string, children: MenuEntry[] = []): MenuEntry => ({ label, target: { kind: 'url', url: `/${label}` }, children })
const page = (id: string, children: MenuEntry[] = []): MenuEntry => ({ label: id, target: { kind: 'entity', entityType: 'page', entityId: id }, children })

describe.each(await bothDatabases())('whole menus on %s', (_name, h) => {
  beforeAll(() => pushSchema(h.db))
  afterAll(() => h.teardown())

  it('saves a menu with everything in it, and saves it again', async () => {
    const first = await saveMenu(h.db, admin, { key: 'main', label: 'Main', items: [
      link('shop', [link('tables', [page('oak')]), link('chairs')]),
      { label: 'Blog', target: { kind: 'url', url: 'https://example.com', openInNew: true } },
    ] })
    expect(first.menu).toMatchObject({ key: 'main', label: 'Main' })
    expect(first.items).toMatchObject([
      { label: 'shop', url: '/shop', position: 0, depth: 0, openInNew: false, children: [
        { label: 'tables', position: 0, depth: 1, children: [{ targetKind: 'entity', targetEntityType: 'page', targetEntityId: 'oak', url: null, depth: 2 }] },
        { label: 'chairs', position: 1, depth: 1 },
      ] },
      { label: 'Blog', position: 1, openInNew: true, children: [] },
    ])

    const [shop, blog] = first.items
    const second = await saveMenu(h.db, admin, { key: 'main', items: [{ ...link('news'), id: blog!.id }, { ...link('copy'), id: blog!.id }, link('contact')] }, { version: first.version })
    expect(second.menu.label).toBe('Main')
    expect(second.items.map(({ label }) => label)).toEqual(['news', 'copy', 'contact'])
    expect(second.items[0]).toMatchObject({ id: blog!.id, createdAtMs: blog!.createdAtMs, openInNew: false })
    expect(second.items.slice(1).map(({ id }) => id)).not.toContain(blog!.id)
    expect(second.items.map(({ id }) => id)).not.toContain(shop!.id)
    expect(await getMenuTree(h.db, 'main')).toEqual(second)
  })

  it('does not overwrite what somebody else changed', async () => {
    const { version, items } = await saveMenu(h.db, admin, { key: 'shared', items: [link('a')] }, { version: null })
    await updateMenuItem(h.db, admin, items[0]!.id, { label: 'A' })
    await expect(saveMenu(h.db, admin, { key: 'shared', items: [] }, { version })).rejects.toMatchObject({ name: 'MenuConflictError' })
    await expect(saveMenu(h.db, admin, { key: 'shared', items: [] }, { version: null })).rejects.toMatchObject({ name: 'MenuConflictError' })
    await expect(saveMenu(h.db, admin, { key: 'shared', items: [] }, { version: '' })).rejects.toMatchObject({ name: 'MenuConflictError' })
    await expect(saveMenu(h.db, admin, { key: 'gone', items: [] }, { version })).rejects.toMatchObject({ name: 'MenuConflictError' })
    expect((await getMenuTree(h.db, 'shared'))?.items.map(({ label }) => label)).toEqual(['A'])
    expect((await saveMenu(h.db, admin, { key: 'shared', items: [] })).items).toEqual([])
  })

  it('creates one menu when two people save it at the same moment', async () => {
    const save = (key: string, label: string, version?: null) => saveMenu(h.db, admin, { key, items: [link(label)] }, { version })
    const [first, second] = await Promise.all([save('new', 'a'), save('new', 'b')])
    expect(first.menu.id).toBe(second.menu.id)
    expect((await getMenuTree(h.db, 'new'))?.items).toHaveLength(1)

    const checked = await Promise.allSettled([save('new-checked', 'a', null), save('new-checked', 'b', null)])
    expect(checked.filter(({ status }) => status === 'fulfilled')).toHaveLength(1)
    expect(checked.find((result) => result.status === 'rejected')?.reason).toMatchObject({ name: 'MenuConflictError' })
  })

  it('keeps the new name that somebody else gives the menu meanwhile', async () => {
    const { menu } = await saveMenu(h.db, admin, { key: 'renamed', label: 'Old', items: [] })
    await Promise.all([saveMenu(h.db, admin, { key: 'renamed', items: [link('a')] }), updateMenu(h.db, admin, menu.id, { label: 'New' })])
    expect(await getMenuTree(h.db, 'renamed')).toMatchObject({ menu: { label: 'New' }, items: [{ label: 'a' }] })
  })

  it('checks everything before it writes', async () => {
    const deep = ['b', 'c', 'd', 'e', 'f'].reduce((child, label) => link(label, [child]), link('a'))
    await expect(saveMenu(h.db, admin, { key: 'wrong', items: [deep] })).rejects.toSatisfy(isMenuDepthExceededError)
    await expect(saveMenu(h.db, admin, { key: 'wrong', items: Array.from({ length: 201 }, (_, i) => link(`l${i}`)) })).rejects.toSatisfy(isMenuLimitExceededError)
    await expect(saveMenu(h.db, admin, { key: 'wrong', items: [{ label: 'x', target: { kind: 'url', url: 'javascript:alert(1)' } }] })).rejects.toSatisfy(isMenuUrlSchemeError)
    await expect(saveMenu(h.db, { id: 'reader' }, { key: 'wrong', items: [] })).rejects.toSatisfy(isMenuAuthorizationError)
    expect(await getMenuTree(h.db, 'wrong')).toBeNull()
    expect((await saveMenu(h.db, admin, { key: 'full', items: Array.from({ length: 200 }, (_, i) => link(`l${i}`)) })).items).toHaveLength(200)
  })

  it('gives a menu as links, without those that lead nowhere', async () => {
    await saveMenu(h.db, admin, { key: 'links', items: [link('home'), page('about', [page('team'), page('draft')]), page('draft', [link('hidden')]), page('jobs')] })
    const asked: [string, string[]][] = []
    const links = await menuLinks(h.db, 'links', async (type, ids) => {
      asked.push([type, ids])
      return new Map([['about', '/about'], ['team', '/about/team'], ['jobs', '/jobs']])
    })
    expect(asked).toEqual([['page', ['about', 'team', 'draft', 'jobs']]])
    const plain = (label: string, href: string, children: unknown[] = []) => ({ label, href, openInNew: false, children })
    expect(links).toEqual([plain('home', '/home'), plain('about', '/about', [plain('team', '/about/team')]), plain('jobs', '/jobs')])
    expect(await menuLinks(h.db, 'links')).toEqual([plain('home', '/home')])
    expect(await menuLinks(h.db, 'nowhere')).toBeNull()
  })
})
