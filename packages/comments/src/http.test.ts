import type { Querier } from '@openprim/db'
import { createD1Client } from '@openprim/db/sqlite/d1'
import { limitVisitors } from '@openprim/util/rate-limit'
import { startD1 } from '@tooling/vitest-config/d1'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { httpComments } from './browser.js'
import { handleComments, type HandleCommentsOptions } from './http.js'
import { comments, commentsD1Sql, commentsSchema, type CommentsDb, type CommentsSchema } from './schema.js'

const SITE = 'https://app.example.com'
const ann = { userId: 'ann', capabilities: [] }, eve = { userId: 'eve', capabilities: ['comments.moderate'] }
const target = { type: 'post', id: '42' }
let db: CommentsDb, stop: () => Promise<void>
let user: { userId: string; capabilities: string[] } | null, allowed: boolean, options: HandleCommentsOptions

beforeAll(async () => {
  const started = await startD1(commentsD1Sql())
  stop = started.stop
  db = createD1Client(started.binding as Parameters<typeof createD1Client>[0], { schema: commentsSchema })
}, 120_000)
afterAll(() => stop?.())
beforeEach(async () => {
  await (db as Querier<CommentsSchema>).delete(comments)
  user = null
  allowed = true
  options = {
    db, origin: SITE, actor: () => user, sanitize: (raw) => raw.replaceAll('<', '&lt;'), mayRead: ({ id }) => id === '42',
    visitorLimit: limitVisitors({ limit: async () => ({ success: allowed }) }, () => '192.0.2.1'),
  }
  // A browser adds the address of the page to a relative one, and its origin to a change.
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    if (init.method === 'POST') headers.set('origin', SITE)
    return handleComments(new Request(new URL(url, SITE), { ...init, headers }), options)
  })
})
afterEach(() => vi.unstubAllGlobals())
const client = httpComments('/api/comments')

it('write, review, answer and remove a comment', async () => {
  const waiting = await client.post({ target, body: 'Is it <oak>?', guest: { name: 'Bob', email: 'bob@example.com' } })
  expect(waiting).toMatchObject({ status: 'pending', bodyHtml: 'Is it &lt;oak>?', author: { kind: 'guest', name: 'Bob' } })
  expect(waiting.author).not.toHaveProperty('email')
  expect(await client.list({ target })).toEqual({ items: [], nextCursor: null })

  user = eve
  expect(await client.list()).toMatchObject({ items: [{ id: waiting.id, author: { email: 'bob@example.com' } }] })
  expect(await client.setStatus(waiting.id, 'published')).toMatchObject({ status: 'published' })
  const answer = await client.post({ target, body: 'Yes.', parentId: waiting.id, status: 'published' })
  expect(answer).toMatchObject({ depth: 1, author: { kind: 'user', userId: 'eve' } })
  expect(await client.edit(answer.id, 'Yes, it is.')).toMatchObject({ body: 'Yes, it is.' })

  user = null
  const first = await client.list({ target, limit: 1, withTotal: true })
  expect(first).toMatchObject({ items: [{ id: waiting.id }], total: 2 })
  expect(await client.list({ target, cursor: first.nextCursor })).toMatchObject({ items: [{ id: answer.id }], nextCursor: null })
  user = eve
  await client.remove(answer.id)
  expect((await client.list({ target, status: ['published', 'trashed'] })).items).toHaveLength(1)
})

it('leave alone what somebody may not see or do', async () => {
  const hidden = { type: 'post', id: 'a draft' }
  user = ann
  for (const ask of [() => client.list({ target: hidden }), () => client.post({ target: hidden, body: 'First!' })]) await expect(ask()).rejects.toMatchObject({ code: 'COMMENT_RECORD_NOT_FOUND', status: 404 })
  for (const ask of [() => client.list(), () => client.list({ target, status: 'spam' }), () => client.post({ target, body: 'x', status: 'published' })]) await expect(ask()).rejects.toMatchObject({ code: 'PERMISSION_DENIED', status: 403 })
  const mine = await client.post({ target, body: 'Nice table!' })
  user = { userId: 'bob', capabilities: [] }
  await expect(client.edit(mine.id, 'Ugly table!')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
  user = null
  await expect(client.remove(mine.id)).rejects.toMatchObject({ code: 'INVALID_SESSION', status: 401 })
})

it('say what was wrong, and when it was too often', async () => {
  await expect(client.post({ target, body: ' ', guest: { name: 'Bob' } })).rejects.toMatchObject({ code: 'COMMENT_VALIDATION', fields: [{ field: 'body', message: expect.stringContaining('write something') }] })
  await expect(client.post({ target, body: 'x' })).rejects.toMatchObject({ code: 'COMMENT_VALIDATION', fields: [{ field: 'guest', message: 'Please enter your name.' }] })
  await expect(client.list({ target, cursor: 'x' })).rejects.toMatchObject({ code: 'COMMENT_INVALID_CURSOR', status: 400 })
  allowed = false
  await expect(client.post({ target, body: 'x', guest: { name: 'Bob' } })).rejects.toMatchObject({ code: 'RATE_LIMITED', status: 429 })
})

it('needs to know who may see a record, and how often somebody may write', async () => {
  for (const missing of ['mayRead', 'visitorLimit']) await expect(handleComments(new Request(SITE), { ...options, [missing]: undefined })).rejects.toThrow(missing)
})
