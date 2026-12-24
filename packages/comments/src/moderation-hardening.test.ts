import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Querier } from '@openprim/db'
import { CLASSIFY_TIMEOUT_MS } from './moderation-control.js'
import { moderate, postModerated, type CommentModerator } from './moderation.js'
import { post, edit, getById, remove, setStatus } from './store.js'
import { comments, commentsSchema, commentsTableSql, type CommentsSchema } from './schema.js'
import type { CommentInput } from './types.js'

const actor = { id: 'moderator', canModerate: true }
const target = { type: 'article', id: 'original-target' }
const sanitize = (text: string) => text.replace(/</g, '&lt;').replace(/>/g, '&gt;')
const input = (): CommentInput => ({ body: 'Original reviewable body', author: { kind: 'guest', name: 'Original author' }, target: { ...target } })
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
let client: PGlite
let db: Querier<CommentsSchema>
beforeEach(async () => {
  client = new PGlite()
  db = drizzle(client, { schema: commentsSchema }) as unknown as Querier<CommentsSchema>
  await client.exec(commentsTableSql())
})
afterEach(async () => {
  vi.useRealTimers(); vi.restoreAllMocks()
  await client.close()
})

describe('moderation failures remain safe and bounded', () => {
  it.each(['synchronous', 'asynchronous'])('normalizes %s classifier errors without exposing their message', async kind => {
    const ref = await post(db, input(), null, sanitize)
    const classify = () => {
      if (kind === 'synchronous') throw new Error('private-provider-payload')
      return Promise.reject(new Error('private-provider-payload'))
    }
    const pending = moderate(db, ref.id, { classify }, actor)
    await expect(pending).rejects.toMatchObject({ code: 'COMMENT_MODERATION' })
    await pending.catch(error => expect(String(error)).not.toContain('private-provider-payload'))
    expect((await getById(db, ref.id, actor))?.status).toBe('pending')
  })

  it('logs a fixed failure code instead of raw provider messages', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const stored = await postModerated(db, input(), null, sanitize, { classify: async () => { throw new Error('private-provider-payload') } })
    expect(stored.status).toBe('pending')
    expect(warn).toHaveBeenCalled()
    expect(JSON.stringify(warn.mock.calls)).not.toContain('private-provider-payload')
  })

  it('bounds a hung queue reclassification and aborts its supplied signal', async () => {
    const ref = await post(db, input(), null, sanitize)
    vi.useFakeTimers()
    const entered = deferred<void>()
    let signal: AbortSignal | undefined
    const moderator: CommentModerator = { classify: (_comment, control?: { signal: AbortSignal }) => {
      signal = control?.signal; entered.resolve()
      return new Promise(() => {})
    } }
    const settled = moderate(db, ref.id, moderator, actor).then(value => ({ value, error: undefined }), error => ({ value: undefined, error }))
    await entered.promise
    await vi.advanceTimersByTimeAsync(CLASSIFY_TIMEOUT_MS + 1)
    // Explicit signal assertion fails before awaiting the old unbounded promise.
    expect(signal?.aborted).toBe(true)
    expect((await settled).error).toMatchObject({ code: 'COMMENT_MODERATION' })
    expect(vi.getTimerCount()).toBe(0)
    expect((await getById(db, ref.id, actor))?.status).toBe('pending')
  })
})

describe('classification snapshots cannot be replaced during I/O', () => {
  it('detaches the caller-owned author and target before posting', async () => {
    const source = input(), entered = deferred<void>(), verdict = deferred<{ status: 'published' }>()
    const pending = postModerated(db, source, null, sanitize, { classify: () => { entered.resolve(); return verdict.promise } })
    await entered.promise
    source.target.id = 'replacement-target'
    if (source.author.kind === 'guest') source.author.name = 'Replacement author'
    verdict.resolve({ status: 'published' })
    const stored = await pending
    expect(stored.target).toEqual(target)
    expect(stored.author).toEqual({ kind: 'guest', name: 'Original author' })
  })

  it('does not let the injected classifier mutate the author being stored', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const source = input()
    const stored = await postModerated(db, source, null, sanitize, { classify: async comment => {
      if (comment.author.kind === 'guest') comment.author.name = 'Injected replacement'
      return { status: 'published' }
    } })
    expect(stored.author).toEqual({ kind: 'guest', name: 'Original author' })
    expect(source.author).toEqual({ kind: 'guest', name: 'Original author' })
  })

  it.each(['edit', 'trash', 'tombstone', 'delete', 'recreate'])('rejects a verdict after concurrent %s instead of publishing a changed row', async change => {
    const ref = await post(db, input(), null, sanitize)
    if (change === 'tombstone') await post(db, { ...input(), parentId: ref.id }, null, sanitize)
    const [snapshot] = await db.select().from(comments).where(eq(comments.id, ref.id))
    const entered = deferred<void>(), verdict = deferred<{ status: 'published' }>()
    const settled = moderate(db, ref.id, { classify: () => { entered.resolve(); return verdict.promise } }, actor)
      .then(value => ({ value, error: undefined }), error => ({ value: undefined, error }))
    await entered.promise
    if (change === 'edit') await edit(db, ref.id, 'Changed after classification began', actor, sanitize)
    else if (change === 'trash') await setStatus(db, ref.id, 'trashed', actor)
    else {
      await remove(db, ref.id, actor)
      if (change === 'recreate') await db.insert(comments).values({ ...snapshot!, seq: snapshot!.seq + 100 })
    }
    verdict.resolve({ status: 'published' })
    const result = await settled
    expect(result.error).toMatchObject({ code: 'COMMENT_MODERATION_CONFLICT' })
    const after = await getById(db, ref.id, actor)
    expect(after?.status).not.toBe('published')
    if (change === 'edit') expect(after?.body).toBe('Changed after classification began')
    if (change === 'delete') expect(after).toBeNull()
    if (change === 'trash' || change === 'tombstone') expect(after?.status).toBe('trashed')
  })
})
