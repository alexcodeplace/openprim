import { createPgliteClient } from '@openprim/db/postgres/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleInbox, type HandleInboxOptions } from './http.js'
import { createDbNotificationStore, notifications, notificationsSchema, pushSchema } from './inbox.js'

const db = createPgliteClient({ schema: notificationsSchema })
const store = createDbNotificationStore(db)
beforeAll(() => pushSchema(db))
beforeEach(() => db.delete(notifications))
afterAll(() => db.$client.close())

const SITE = 'https://app.example.com'
const ann = { db, origin: SITE, actor: () => ({ userId: 'ann' }) } satisfies HandleInboxOptions

function ask(query = '', options: HandleInboxOptions = ann) {
  return handleInbox(new Request(`${SITE}/api/inbox${query}`), options)
}
function mark(body: unknown, { headers = { origin: SITE }, options = ann as HandleInboxOptions }: { headers?: Record<string, string>; options?: HandleInboxOptions } = {}) {
  return handleInbox(new Request(`${SITE}/api/inbox`, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) }), options)
}
const errorOf = async (response: Response) => [response.status, (await response.json() as { error: { code: string } }).error.code]

describe('handleInbox', () => {
  it('gives the pages of the person who is signed in, and null after the last one', async () => {
    for (const title of ['one', 'two', 'three']) await store.put({ userId: 'ann', title })
    await store.put({ userId: 'bob', title: 'not yours' })

    const first = await ask('?limit=2&userId=bob')
    expect(first.headers.get('cache-control')).toBe('private, no-store')
    const page = await first.json() as { items: { title: string }[]; nextCursor: string }
    expect(page.items.map(({ title }) => title)).toEqual(['three', 'two'])
    expect(await (await ask(`?limit=2&cursor=${page.nextCursor}`)).json()).toMatchObject({ items: [{ title: 'one' }], nextCursor: null })
    expect(await (await ask('?count=unread')).json()).toEqual({ unread: 3 })
  })

  it('asks a store of your own for a page of a sensible size', async () => {
    const list = vi.fn(store.list)
    const own: HandleInboxOptions = { store: { ...store, list }, origin: SITE, actor: ann.actor }
    for (const query of ['?limit=1000000', '?limit=-1', '?limit=x', '?limit=2.9', '']) expect((await ask(query, own)).status).toBe(200)
    expect(list.mock.calls.map(([, query]) => query?.limit)).toEqual([200, 20, 20, 2, undefined])
  })

  it('marks what you name, or all, and only your own', async () => {
    const [mine, , theirs] = [await store.put({ userId: 'ann', title: 'a' }), await store.put({ userId: 'ann', title: 'b' }), await store.put({ userId: 'bob', title: 'c' })]
    const response = await mark({ ids: [mine.id, theirs.id] })
    expect([response.status, await response.text()]).toEqual([204, ''])
    expect(await (await ask('?unreadOnly=true')).json()).toMatchObject({ items: [{ title: 'b' }] })
    expect((await mark({ ids: 'all' })).status).toBe(204)
    expect(await store.unreadCount('ann')).toBe(0)
    expect(await store.unreadCount('bob')).toBe(1)
  })

  it('refuses a change from another website before it asks who is there', async () => {
    const actor = vi.fn(() => ({ userId: 'ann' }))
    const options = { ...ann, actor }
    for (const headers of [{ origin: 'https://evil.example.com' }, { origin: 'null' }, { 'sec-fetch-site': 'cross-site' }, {}] as Record<string, string>[]) {
      expect(await errorOf(await mark({ ids: 'all' }, { headers, options }))).toEqual([403, 'WRONG_ORIGIN'])
    }
    expect(actor).not.toHaveBeenCalled()
    const several = { ...ann, origin: ['https://other.example.com', `${SITE}/`] }
    expect((await mark({ ids: 'all' }, { options: several })).status).toBe(204)
  })

  it('answers 401 when nobody is signed in, and passes on what your sign-in says', async () => {
    expect(await errorOf(await ask('', { ...ann, actor: () => null }))).toEqual([401, 'INVALID_SESSION'])
    expect(await errorOf(await ask('', { ...ann, actor: async () => ({ userId: '' }) }))).toEqual([401, 'INVALID_SESSION'])
    const locked = Object.assign(new Error('inside'), { publicError: { code: 'LOCKED', status: 423 } })
    expect(await errorOf(await ask('', { ...ann, actor: async () => { throw locked } }))).toEqual([423, 'LOCKED'])
  })

  it('sends the cookies of your sign-in along, also with an error', async () => {
    const renewed = (then: () => { userId: string } | null): HandleInboxOptions => ({
      ...ann,
      actor(answer) {
        answer.append('set-cookie', 'access=1; HttpOnly')
        answer.append('set-cookie', 'refresh=2; HttpOnly')
        return then()
      },
    })
    for (const response of [await ask('', renewed(() => ({ userId: 'ann' }))), await mark({ ids: [] }, { options: renewed(() => ({ userId: 'ann' })) }), await ask('', renewed(() => null))]) {
      expect(response.headers.getSetCookie()).toEqual(['access=1; HttpOnly', 'refresh=2; HttpOnly'])
    }
  })

  it('says what is wrong with a request, in your words', async () => {
    for (const body of ['', '{', 'null', '[]', {}, { ids: 'some' }, { ids: [1] }, { ids: [''] }, { ids: ['a\u0000'] }, { ids: ['a\ud800'] }, { ids: ['x'.repeat(70_000)] }, { ids: Array.from({ length: 1001 }, String) }]) {
      expect(await errorOf(await mark(body)), JSON.stringify(body).slice(0, 40)).toEqual([422, 'INBOX_VALIDATION'])
    }
    expect(await errorOf(await ask('?cursor=x'))).toEqual([400, 'INVALID_CURSOR'])
    const put = await handleInbox(new Request(`${SITE}/api/inbox`, { method: 'PUT' }), { ...ann, texts: { METHOD_NOT_ALLOWED: 'Geht nicht.' } })
    expect(put.headers.get('allow')).toBe('GET, POST')
    expect(await put.json()).toEqual({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Geht nicht.', fields: [] } })
  })

  it('keeps what broke inside to itself, and tells you', async () => {
    const report = vi.fn()
    const broken = new Error('password of the database')
    const response = await ask('', { store: { ...store, list: async () => { throw broken } }, origin: SITE, actor: ann.actor, report })
    expect(await response.text()).not.toContain('password')
    expect(response.status).toBe(500)
    expect(report).toHaveBeenCalledWith(broken)
  })
})
