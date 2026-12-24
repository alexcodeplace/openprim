// @vitest-environment node
import { contentSchema, defineContentType, pushSchema, registerContentTypes, type ContentChange, type ContentDb } from '@openprim/content'
import { handleContent } from '@openprim/content/http'
import { createD1Client } from '@openprim/db/sqlite/d1'
import { startD1 } from '@tooling/vitest-config/d1'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { httpContent } from './http.js'

const SITE = 'https://app.example.com'
const rights = ['create', 'read', 'readPrivate', 'editOwn', 'editOthers', 'editPublished', 'publish', 'deleteOwn', 'deleteOthers', 'deletePublished'].map((name) => `post.${name}`)
const post = { type: 'post', title: 'Hello', body: '<p>Hi</p>' }
const changes: ContentChange[] = []
let db: ContentDb, stop: () => Promise<void>
let user: { userId: string; capabilities: string[] } | null

beforeAll(async () => {
  const started = await startD1()
  stop = started.stop
  db = createD1Client(started.binding as Parameters<typeof createD1Client>[0], { schema: contentSchema })
  await pushSchema(db)
  await registerContentTypes(db, [defineContentType({ key: 'post', name: 'Post', public: true })])
}, 120_000)
afterAll(() => stop?.())
beforeEach(() => {
  user = { userId: 'eve', capabilities: rights }
  // A browser adds the address of the page to a relative one, and its origin to a change.
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    if (init.method === 'POST') headers.set('origin', SITE)
    return handleContent(new Request(new URL(url, SITE), { ...init, headers }), {
      db, origin: SITE, actor: () => user, sanitize: (html) => html.replaceAll('<script>', ''), onChange: (change) => { changes.push(change); return [] },
    })
  })
})
afterEach(() => vi.unstubAllGlobals())
const client = httpContent('/api/admin/content')

it('write, publish and delete an entry, with dates as dates', async () => {
  const entry = await client.create({ ...post, slug: 'hello', body: '<p>Hi</p><script>' })
  expect(entry).toMatchObject({ status: 'draft', author: 'eve', body: '<p>Hi</p>', publishedAt: null })
  expect(entry.updatedAt).toBeInstanceOf(Date)
  const changed = await client.update(entry.id, { title: 'Hello again' }, { version: entry.updatedAt })
  expect(changed.title).toBe('Hello again')
  await expect(client.update(entry.id, { title: 'Too late' }, { version: entry.updatedAt })).rejects.toMatchObject({ code: 'CONTENT_CHANGED', status: 409 })

  expect((await client.publish(entry.id)).publishedAt).toBeInstanceOf(Date)
  const { items, nextCursor, total } = await client.list({ types: ['post'], date: { field: 'createdAt', after: new Date(0) }, search: 'again', withTotal: true })
  expect([items.map(({ title }) => title), nextCursor, total]).toEqual([['Hello again'], null, 1])
  expect(items[0]!.createdAt).toEqual(entry.createdAt)
  expect((await client.unpublish(entry.id)).status).toBe('draft')
  expect((await client.trash(entry.id)).status).toBe('trashed')
  expect((await client.restore(entry.id)).status).toBe('draft')
  await client.remove(entry.id)
  expect((await client.list({ types: ['post'] })).items).toEqual([])
  expect(changes.map(({ action, userId }) => [action, userId])).toEqual(
    ['created', 'updated', 'published', 'unpublished', 'trashed', 'restored', 'removed'].map((what) => [`entry.${what}`, 'eve']),
  )

  const at = new Date(Date.now() + 86_400_000), next = await client.create({ ...post, slug: 'later' })
  expect(await client.schedule(next.id, at)).toMatchObject({ status: 'scheduled', publishedAt: at })
})

it('say what was wrong', async () => {
  await expect(client.create({ ...post, slug: 'not an address' })).rejects.toMatchObject({ code: 'CONTENT_INVALID', status: 422, fields: [{ field: 'slug', message: expect.stringContaining('without spaces') }] })
  await expect(client.create({ ...post, slug: 'x', status: 'published' } as never)).rejects.toMatchObject({ code: 'CONTENT_INVALID', fields: [{ field: 'status' }] })
  await expect(client.list({ limit: 1_000 })).rejects.toMatchObject({ code: 'CONTENT_QUERY_INVALID', fields: [{ field: 'limit' }] })
  await expect(client.publish('x')).rejects.toMatchObject({ code: 'INVALID_INPUT', fields: [{ field: 'id' }] })
  await expect(client.publish(crypto.randomUUID())).rejects.toMatchObject({ code: 'CONTENT_NOT_FOUND', status: 404 })
})

it('take only an answer of their own', async () => {
  const page = '<!doctype html><title>Sign in</title>'
  for (const body of [page, '{}', '{"list":null}', '{"list":{}}', '{"publish":null}', '{"publish":{"ok":true}}', '{"items":[]}']) {
    vi.stubGlobal('fetch', async () => new Response(body))
    await expect(client.list(), body).rejects.toMatchObject({ code: 'NOT_OURS' })
    await expect(client.publish('x'), body).rejects.toMatchObject({ code: 'NOT_OURS' })
    await expect(client.remove('x'), body).rejects.toMatchObject({ code: 'NOT_OURS' })
  }
})

it('let nobody do what they have no right for', async () => {
  const mine = await client.create({ ...post, slug: 'mine' })
  user = { userId: 'bob', capabilities: ['post.read'] }
  await expect(client.create({ ...post, slug: 'his' })).rejects.toMatchObject({ code: 'CONTENT_NOT_FOUND' })
  await expect(client.trash(mine.id)).rejects.toMatchObject({ code: 'CONTENT_NOT_FOUND' })
  user = null
  await expect(client.list()).rejects.toMatchObject({ code: 'INVALID_SESSION', status: 401 })
})
