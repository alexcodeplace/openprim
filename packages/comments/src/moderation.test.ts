import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Querier } from '@openprim/db'
import { isPermissionDeniedError } from '@openprim/util/actor'
import { CommentModerationError, CommentNotFoundError, isCommentError } from './errors.js'
import type { CommentModerator } from './moderation.js'
import { CLASSIFY_TIMEOUT_MS } from './moderation-control.js'
import { commentsSchema, commentsTableSql, type CommentsSchema } from './schema.js'
import { getById, moderate, post } from './store.js'

const target = { type: 'post', id: 'p1' }, guest = { name: 'Alice' }
const ann = { userId: 'ann', capabilities: [] }, openprim = { userId: 'openprim', capabilities: ['comments.moderate'] }
const sanitize = (raw: string) => raw
const says = (status: unknown): CommentModerator => ({ classify: async () => ({ status }) }) as CommentModerator

const client = new PGlite()
const db = drizzle(client, { schema: commentsSchema }) as unknown as Querier<CommentsSchema>
beforeAll(async () => { await client.exec(commentsTableSql()) })
afterAll(() => client.close())
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('a new comment with a moderator', () => {
  it('gets the status that the moderator gives', async () => {
    for (const status of ['published', 'pending', 'spam'] as const) {
      expect((await post(db, null, { target, body: 'hi', guest }, { sanitize, moderator: says(status) })).status).toBe(status)
      expect((await post(db, ann, { target, body: 'hi' }, { sanitize, moderator: says(status) })).status).toBe(status)
    }
  })

  it('waits when the moderator fails, takes too long or says something else', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const statusWith = async (moderator: CommentModerator) => (await post(db, null, { target, body: 'hi', guest }, { sanitize, moderator })).status
    expect(await statusWith({ classify: async () => { throw new Error('down') } })).toBe('pending')
    for (const wrong of ['approved', 'trashed', undefined, null, 'PUBLISHED', 123]) expect(await statusWith(says(wrong))).toBe('pending')
    expect(warn).toHaveBeenCalledWith({ event: 'comment_moderation_failed', code: 'COMMENT_MODERATION' })

    vi.useFakeTimers()
    const late = statusWith({ classify: () => new Promise(() => {}) })
    await vi.advanceTimersByTimeAsync(CLASSIFY_TIMEOUT_MS)
    vi.useRealTimers()
    expect(await late).toBe('pending')
  })

  it('does not ask when somebody who may decides', async () => {
    const classify = vi.fn(async () => ({ status: 'spam' as const }))
    await expect(post(db, null, { target, body: 'hi', guest, status: 'published' }, { sanitize, moderator: { classify } })).rejects.toSatisfy(isPermissionDeniedError)
    expect((await post(db, openprim, { target, body: 'hi', status: 'published' }, { sanitize, moderator: { classify } })).status).toBe('published')
    expect(classify).not.toHaveBeenCalled()
  })
})

describe('moderate', () => {
  it('asks again about a comment that is there', async () => {
    const { id } = await post(db, ann, { target, body: 'review me' }, { sanitize })
    expect(await moderate(db, openprim, id, says('spam'))).toMatchObject({ id, status: 'spam', body: 'review me' })
    await expect(moderate(db, ann, id, says('published'))).rejects.toSatisfy(isPermissionDeniedError)
    await expect(moderate(db, openprim, 'nowhere', says('spam'))).rejects.toBeInstanceOf(CommentNotFoundError)
  })

  it('changes nothing when the moderator fails', async () => {
    const { id } = await post(db, ann, { target, body: 'stable' }, { sanitize })
    for (const moderator of [says('approved'), { classify: async () => { throw new Error('transient') } } satisfies CommentModerator]) {
      const failure = await moderate(db, openprim, id, moderator).catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(CommentModerationError)
      expect(isCommentError(failure)).toBe(true)
    }
    expect((await getById(db, openprim, id))!.status).toBe('pending')
  })
})
