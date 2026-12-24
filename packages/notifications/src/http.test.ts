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

function ask(call: string, input: object = {}, options: HandleInboxOptions = ann) {
  return handleInbox(new Request(`${SITE}/api/inbox?${new URLSearchParams({ call, input: JSON.stringify(input) })}`), options)
}
function mark(input: object, { headers = { origin: SITE }, options = ann as HandleInboxOptions }: { headers?: Record<string, string>; options?: HandleInboxOptions } = {}) {
  return handleInbox(new Request(`${SITE}/api/inbox?call=markRead`, { method: 'POST', headers, body: JSON.stringify(input) }), options)
}
const errorOf = async (response: Response) => [response.status, (await response.json() as { error: { code: string } }).error.code]

describe('handleInbox', () => {
  it('gives the pages of the person who is signed in, and null after the last one', async () => {
    for (const title of ['one', 'two', 'three']) await store.put({ userId: 'ann', title })
    await store.put({ userId: 'bob', title: 'not yours' })

    const first = await ask('list', { limit: 2, userId: 'bob' })
    expect(first.headers.get('cache-control')).toBe('private, no-store')
    const { list } = await first.json() as { list: { items: { title: string }[]; nextCursor: string } }
    expect(list.items.map(({ title }) => title)).toEqual(['three', 'two'])
    expect(await (await ask('list', { limit: 2, cursor: list.nextCursor })).json()).toMatchObject({ list: { items: [{ title: 'one' }], nextCursor: null } })
    expect(await (await ask('unreadCount')).json()).toEqual({ unreadCount: 3 })
  })

  it('asks a store of your own for a page of a sensible size', async () => {
    const list = vi.fn(store.list)
    const own: HandleInboxOptions = { store: { ...store, list }, origin: SITE, actor: ann.actor }
    for (const input of [{ limit: 1_000_000 }, { limit: -1 }, { limit: 2.9 }, {}]) expect((await ask('list', input, own)).status).toBe(200)
    expect(list.mock.calls.map(([, query]) => query?.limit)).toEqual([200, 20, 2, undefined])
  })

  it('marks what you name, or all, and only your own', async () => {
    const [mine, , theirs] = [await store.put({ userId: 'ann', title: 'a' }), await store.put({ userId: 'ann', title: 'b' }), await store.put({ userId: 'bob', title: 'c' })]
    expect((await mark({ ids: [mine.id, theirs.id] })).status).toBe(200)
    expect(await (await ask('list', { unreadOnly: true })).json()).toMatchObject({ list: { items: [{ title: 'b' }] } })
    expect((await mark({ ids: 'all' })).status).toBe(200)
    expect(await store.unreadCount('ann')).toBe(0)
    expect(await store.unreadCount('bob')).toBe(1)
  })

  it('refuses a change from another website, and somebody who is not signed in', async () => {
    await store.put({ userId: 'ann', title: 'a' })
    expect(await errorOf(await mark({ ids: 'all' }, { headers: { origin: 'https://evil.example.com' } }))).toEqual([403, 'WRONG_ORIGIN'])
    for (const user of [null, { userId: '' }]) {
      const options = { ...ann, actor: async () => user }
      expect(await errorOf(await ask('list', {}, options))).toEqual([401, 'INVALID_SESSION'])
      expect(await errorOf(await mark({ ids: 'all' }, { options }))).toEqual([401, 'INVALID_SESSION'])
    }
    expect(await store.unreadCount('ann')).toBe(1)
  })

  it('says what is wrong with a request, in your words', async () => {
    for (const input of [{}, { ids: 'some' }, { ids: [1] }, { ids: [''] }, { ids: ['a\u0001'] }, { ids: ['x'.repeat(201)] }, { ids: Array.from({ length: 1001 }, String) }]) {
      expect(await errorOf(await mark(input)), JSON.stringify(input).slice(0, 40)).toEqual([422, 'INBOX_VALIDATION'])
    }
    expect(await errorOf(await mark({ ids: ['x'.repeat(70_000)] }))).toEqual([413, 'TOO_BIG'])
    const wrong = await ask('list', { cursor: 'x' }, { ...ann, texts: { INVALID_CURSOR: 'Gibt es nicht.' } })
    expect([wrong.status, await wrong.json()]).toEqual([400, { error: { code: 'INVALID_CURSOR', message: 'Gibt es nicht.', fields: [] } }])
  })

  it('keeps what broke inside to itself, and tells you', async () => {
    const report = vi.fn()
    const broken = new Error('password of the database')
    const response = await ask('list', {}, { store: { ...store, list: async () => { throw broken } }, origin: SITE, actor: ann.actor, report })
    expect(await response.text()).not.toContain('password')
    expect(response.status).toBe(500)
    expect(report).toHaveBeenCalledWith(broken)
  })
})
