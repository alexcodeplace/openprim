import { PGlite } from '@electric-sql/pglite'
import { startD1 } from '@tooling/vitest-config/d1'
import { eq, sql } from 'drizzle-orm'
import { pgTable, text } from 'drizzle-orm/pg-core'
import { drizzle } from 'drizzle-orm/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Querier } from '@openprim/db'
import { createD1Client } from '@openprim/db/sqlite/d1'
import { isPermissionDeniedError, system, type Actor } from '@openprim/util/actor'
import { CommentNotFoundError, CommentSanitizationError, CommentValidationError } from './errors.js'
import { pushSchema } from './migrate.js'
import { MAX_BODY_LEN } from './model.js'
import { comments, commentsSchema, type CommentsDb, type CommentsSchema } from './schema.js'
import { count, edit, getById, list, moderate, post, remove, removeTarget, setStatus } from './store.js'
import type { CommentChange, CommentInput, CommentStatus, CommentTarget } from './types.js'

type Db = Querier<CommentsSchema>

const sanitize = (raw: string) => raw.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const options = { sanitize }
const target: CommentTarget = { type: 'post', id: 'p1' }
const ann: Actor = { userId: 'ann', capabilities: [] }
const bob: Actor = { userId: 'bob', capabilities: ['comments.other'] }
const moderator: Actor = { userId: 'mod', capabilities: ['comments.moderate'] }
const guest = { name: 'Gil', email: 'gil@secret.test', url: 'https://gil.example' }

const commentLog = pgTable('comment_log', { action: text('action').notNull() })

interface Opened { db: CommentsDb; stop(): Promise<void> }
async function postgres(): Promise<Opened> {
  const client = new PGlite()
  return { db: drizzle(client, { schema: commentsSchema }) as unknown as Db, stop: () => client.close() }
}
async function d1(): Promise<Opened> {
  const { binding, stop } = await startD1()
  // An app has one client, for the tables of all its packages.
  const schema = { ...commentsSchema, members: pgTable('members', { id: text('id').primaryKey() }) }
  return { db: createD1Client(binding, { schema }), stop }
}

describe.each([['PostgreSQL', postgres], ['D1', d1]] as const)('comments on %s', (_name, open) => {
  let db: CommentsDb
  let stop: Opened['stop']
  const say = (actor: Actor | null, body: string, more: Partial<CommentInput> = {}) => post(db, actor, { target, body, ...(actor ? {} : { guest }), ...more }, options)
  const bodies = async (...args: [Actor | null, Parameters<typeof list>[2]]) => (await list(db, ...args)).items.map(({ body }) => body)

  beforeAll(async () => {
    ({ db, stop } = await open())
    await pushSchema(db)
    await pushSchema(db) // can run again
  }, 60_000)
  beforeEach(async () => { await (db as Db).delete(comments) })
  afterAll(() => stop())

  describe('a new comment', () => {
    it('is from who is signed in, and waits for a moderator', async () => {
      const comment = await say(ann, 'hi<script>alert(1)</script> <b>')
      expect(comment).toMatchObject({ target, author: { kind: 'user', userId: 'ann' }, body: 'hi<script>alert(1)</script> <b>', bodyHtml: 'hi &lt;b&gt;', status: 'pending', depth: 0, parentId: null, editedAt: null })
      expect(await getById(db, moderator, comment.id)).toEqual(comment)
      expect(await bodies(null, { target })).toEqual([])
    })

    it('is from a guest when nobody is, and only moderators see the address', async () => {
      const { id, author } = await say(null, 'hey')
      expect(author).toEqual({ kind: 'guest', name: 'Gil', url: 'https://gil.example' })
      await setStatus(db, moderator, id, 'published')
      for (const actor of [null, ann]) {
        expect((await getById(db, actor, id))!.author).toEqual({ kind: 'guest', name: 'Gil', url: 'https://gil.example' })
        expect(JSON.stringify(await list(db, actor, { target }))).not.toContain('secret')
      }
      expect((await getById(db, moderator, id))!.author).toEqual({ kind: 'guest', ...guest })
      expect((await list(db, moderator, { status: 'published' })).items[0]!.author).toEqual({ kind: 'guest', ...guest })
    })

    it('needs to say who it is from, and only once', async () => {
      await expect(post(db, null, { target, body: 'x' }, options)).rejects.toMatchObject({ field: 'guest' })
      await expect(say(ann, 'x', { guest })).rejects.toMatchObject({ field: 'guest' })
      await expect(say(null, 'x', { guest: { name: ' ' } })).rejects.toMatchObject({ field: 'guest.name' })
    })

    it('has a text, on a record, and your sanitize', async () => {
      for (const body of ['', '  ', 'x'.repeat(MAX_BODY_LEN + 1)]) await expect(say(ann, body)).rejects.toMatchObject({ field: 'body' })
      await expect(say(ann, 'x', { target: { type: '', id: '1' } })).rejects.toMatchObject({ field: 'target' })
      for (const wrong of [undefined, 42]) await expect(post(db, ann, { target, body: 'x' }, { sanitize: wrong as never })).rejects.toBeInstanceOf(CommentSanitizationError)
    })

    it('gets another status only from a moderator', async () => {
      await expect(say(ann, 'x', { status: 'published' })).rejects.toSatisfy(isPermissionDeniedError)
      await expect(say(null, 'x', { status: 'published' })).rejects.toSatisfy(isPermissionDeniedError)
      await expect(say(moderator, 'x', { status: 'loud' as never })).rejects.toMatchObject({ field: 'status' })
      expect((await say(moderator, 'x', { status: 'published' })).status).toBe('published')
      expect((await say(system, 'x', { status: 'published' })).status).toBe('published')
    })

    it('can answer another one, five levels deep', async () => {
      let parentId: string | undefined
      const depths: number[] = []
      for (let i = 0; i < 7; i++) {
        const comment = await say(ann, `level ${i}`, { parentId })
        depths.push(comment.depth)
        parentId = comment.id
      }
      expect(depths).toEqual([0, 1, 2, 3, 4, 5, 5])
      await expect(say(ann, 'x', { parentId: 'nowhere' })).rejects.toMatchObject({ field: 'parentId' })
      await expect(say(ann, 'x', { parentId, target: { type: 'post', id: 'other' } })).rejects.toMatchObject({ field: 'parentId' })
    })

    it('has no link that runs code, also when one was stored earlier', async () => {
      for (const url of ['javascript:alert(1)', ' JaVaScRiPt:alert(1)', 'java\nscript:alert(1)', 'data:text/html,x']) {
        await expect(say(null, 'x', { guest: { name: 'Gil', url } })).rejects.toMatchObject({ field: 'guest.url' })
      }
      const { id } = await say(null, 'x')
      await (db as Db).update(comments).set({ authorUrl: 'javascript:alert(1)', status: 'published' }).where(sql`id = ${id}`)
      expect((await getById(db, null, id))!.author).toEqual({ kind: 'guest', name: 'Gil' })
    })
  })

  describe('changes', () => {
    it('are for the author and for moderators', async () => {
      const own = await say(ann, 'mine'), foreign = await say(null, 'guest')
      for (const [actor, id] of [[bob, own.id], [bob, foreign.id], [ann, foreign.id]] as const) {
        await expect(edit(db, actor, id, 'x', options)).rejects.toSatisfy(isPermissionDeniedError)
        await expect(remove(db, actor, id)).rejects.toSatisfy(isPermissionDeniedError)
      }
      await expect(setStatus(db, ann, own.id, 'published')).rejects.toSatisfy(isPermissionDeniedError)
      await expect(removeTarget(db, ann, target)).rejects.toSatisfy(isPermissionDeniedError)
      expect(await edit(db, moderator, foreign.id, 'better', options)).toMatchObject({ body: 'better', author: { name: 'Gil' } })
      for (const change of [() => edit(db, ann, 'nowhere', 'x', options), () => setStatus(db, moderator, 'nowhere', 'spam'), () => remove(db, ann, 'nowhere')]) {
        await expect(change()).rejects.toBeInstanceOf(CommentNotFoundError)
      }
    })

    it('clean the text again, and wait for a moderator again', async () => {
      const { id } = await say(ann, 'first')
      const after = async (status: CommentStatus, actor: Actor) => {
        await setStatus(db, moderator, id, status)
        return (await edit(db, actor, id, '<script>x</script>changed', options)).status
      }
      expect(await after('published', ann)).toBe('pending')
      expect(await after('published', moderator)).toBe('published')
      for (const status of ['pending', 'spam', 'trashed'] as const) expect(await after(status, ann)).toBe(status)
      expect(await getById(db, moderator, id)).toMatchObject({ bodyHtml: 'changed', editedAt: expect.any(String) })
      await expect(edit(db, ann, id, ' ', options)).rejects.toMatchObject({ field: 'body' })
      await expect(edit(db, ann, id, 'x', {} as never)).rejects.toBeInstanceOf(CommentSanitizationError)
    })

    it('keep the place of a comment that has answers', async () => {
      const parent = await say(ann, 'parent'), answer = await say(bob, 'answer', { parentId: parent.id })
      await remove(db, ann, parent.id)
      expect(await getById(db, moderator, parent.id)).toMatchObject({ body: '', bodyHtml: '', status: 'trashed' })
      expect(await getById(db, bob, answer.id)).toMatchObject({ parentId: parent.id })
      await remove(db, bob, answer.id)
      expect(await getById(db, moderator, answer.id)).toBeNull()
      const old = await say(null, 'guest')
      await say(ann, 'answer', { parentId: old.id })
      await remove(db, moderator, old.id)
      expect((await getById(db, moderator, old.id))!.author).toEqual({ kind: 'guest', name: '' })
    })

    it('delete everything on a record', async () => {
      const parent = await say(ann, 'parent')
      await say(bob, 'answer', { parentId: parent.id })
      const kept = await say(ann, 'kept', { target: { type: 'post', id: 'other' } })
      await removeTarget(db, moderator, target)
      expect((await list(db, moderator, {})).items.map(({ id }) => id)).toEqual([kept.id])
    })

    it('are told to you, and your queries are saved together with them', async () => {
      await (db as Db).execute(sql`CREATE TABLE IF NOT EXISTS comment_log (action text NOT NULL)`)
      const seen: CommentChange[] = []
      const onChange = (change: CommentChange) => {
        seen.push(change)
        return [sql`INSERT INTO comment_log (action) VALUES (${change.action})`]
      }
      const { id } = await post(db, null, { target, body: 'one', guest }, { sanitize, onChange })
      await setStatus(db, moderator, id, 'published', { onChange })
      await edit(db, moderator, id, 'two', { sanitize, onChange })
      await moderate(db, moderator, id, { classify: async () => ({ status: 'spam' }) }, { onChange })
      // The first one is built with the client of the app, and has to go with the rest all the same.
      const failing = () => [(db as Db).insert(commentLog).values({ action: 'lost' }), sql`INSERT INTO no_such_table VALUES (1)`]
      await expect(remove(db, moderator, id, { onChange: failing })).rejects.toThrow()
      expect(await getById(db, moderator, id)).toMatchObject({ body: 'two', status: 'spam' })
      expect(await (db as Db).select().from(commentLog).where(eq(commentLog.action, 'lost'))).toEqual([])
      await remove(db, moderator, id, { onChange })
      await say(ann, 'three')
      await removeTarget(db, moderator, target, { onChange })

      expect(seen.map(({ action, userId, before, after }) => [action, userId, before?.status, after?.status])).toEqual([
        ['comment.posted', null, undefined, 'pending'], ['comment.moderated', 'mod', 'pending', 'published'], ['comment.edited', 'mod', 'published', 'published'],
        ['comment.moderated', 'mod', 'published', 'spam'], ['comment.removed', 'mod', 'spam', undefined], ['comment.removed', 'mod', 'pending', undefined],
      ])
      expect(seen[0]).toMatchObject({ id, target, after: { author: { email: guest.email } } })
      const log = await (db as Db).execute(sql`SELECT count(*) AS n FROM comment_log`) as unknown as { rows?: { n: unknown }[] } | { n: unknown }[]
      expect(Number((Array.isArray(log) ? log : log.rows!)[0]!.n)).toBe(seen.length)
    })
  })

  it('tells once that a comment is removed when two people do it', async () => {
    const { id } = await say(ann, 'twice')
    await (db as Db).execute(sql`CREATE TABLE IF NOT EXISTS comment_log (action text NOT NULL)`)
    const onChange = () => [(db as Db).insert(commentLog).values({ action: 'twice' })]
    const removed = await Promise.allSettled([ann, moderator].map((actor) => remove(db, actor, id, { onChange })))
    expect(removed.filter(({ status }) => status === 'fulfilled')).toHaveLength(1)
    expect(removed.find((result) => result.status === 'rejected')?.reason).toBeInstanceOf(CommentNotFoundError)
    expect(await getById(db, moderator, id)).toBeNull()
    expect(await (db as Db).select().from(commentLog).where(eq(commentLog.action, 'twice'))).toHaveLength(1)
  })

  describe('reading', () => {
    it('gives everybody what is published, authors their own and moderators all', async () => {
      const own = await say(ann, 'mine'), foreign = await say(null, 'hey')
      for (const status of ['pending', 'published', 'spam', 'trashed'] as const) {
        const seenBy = async (actor: Actor | null, id: string) => (await getById(db, actor, id))?.status ?? null
        for (const { id } of [own, foreign]) {
          await setStatus(db, moderator, id, status)
          for (const actor of [null, bob]) expect(await seenBy(actor, id)).toBe(status === 'published' ? status : null)
          expect(await seenBy(moderator, id)).toBe(status)
        }
        expect(await seenBy(ann, own.id)).toBe(status)
        expect(await seenBy(ann, foreign.id)).toBe(status === 'published' ? status : null)
      }
      expect(await getById(db, moderator, 'nowhere')).toBeNull()
    })

    it('lists the published comments of a record, and everything else only for moderators', async () => {
      await say(moderator, 'public', { status: 'published' })
      await say(ann, 'waiting')
      await say(ann, 'elsewhere', { target: { type: 'page', id: 'p1' } })
      for (const actor of [null, ann, moderator]) {
        expect(await bodies(actor, { target })).toEqual(['public'])
        expect(await bodies(actor, { target, status: [] })).toEqual(['public'])
      }
      for (const query of [{ target, status: 'pending' as const }, { target, status: ['published', 'spam'] as CommentStatus[] }, {}, { status: 'published' as const }, { status: [] }]) {
        for (const actor of [null, ann]) await expect(list(db, actor, query)).rejects.toSatisfy(isPermissionDeniedError)
      }
      expect(await bodies(moderator, {})).toEqual(['elsewhere', 'waiting'])
      expect(await bodies(moderator, { status: [] })).toEqual(['elsewhere', 'waiting'])
      expect(await bodies(moderator, { target, status: ['pending', 'published'] })).toEqual(['public', 'waiting'])
      expect(await count(db, target)).toBe(1)
    })

    it('goes through pages without a gap, and counts when asked', async () => {
      for (let i = 0; i < 5; i++) await say(moderator, String(i), { status: 'published' })
      for (const order of ['oldest', 'newest'] as const) {
        const walked: string[] = []
        let cursor: string | null = null
        do {
          const page = await list(db, null, { target, order, limit: 2, cursor, withTotal: true })
          expect(page.total).toBe(5)
          walked.push(...page.items.map(({ body }) => body))
          cursor = page.nextCursor
        } while (cursor)
        expect(walked).toEqual(order === 'oldest' ? ['0', '1', '2', '3', '4'] : ['4', '3', '2', '1', '0'])
      }
      expect(await list(db, null, { target })).not.toHaveProperty('total')
      await expect(list(db, null, { target, cursor: 'broken' })).rejects.toMatchObject({ code: 'COMMENT_INVALID_CURSOR' })
    })
  })

  describe('the condition of the app', () => {
    const scope = sql`${comments.targetId} <> 'p2'`
    const other: CommentTarget = { type: 'post', id: 'p2' }

    it('limits every read and change', async () => {
      const inside = await say(moderator, 'hi', { status: 'published' }), outside = await say(moderator, 'hi', { target: other, status: 'published' })
      expect((await list(db, null, { target }, { scope })).items.map(({ id }) => id)).toEqual([inside.id])
      expect((await list(db, null, { target: other }, { scope })).items).toEqual([])
      expect([await count(db, target, { scope }), await count(db, other, { scope })]).toEqual([1, 0])
      expect((await list(db, moderator, { status: 'published' }, { scope })).items.map(({ id }) => id)).toEqual([inside.id])
      expect(await getById(db, moderator, outside.id, { scope })).toBeNull()

      for (const change of [
        () => edit(db, moderator, outside.id, 'changed', { sanitize, scope }),
        () => setStatus(db, moderator, outside.id, 'spam', { scope }),
        () => remove(db, moderator, outside.id, { scope }),
        () => moderate(db, moderator, outside.id, { classify: async () => ({ status: 'spam' }) }, { scope }),
      ]) await expect(change()).rejects.toBeInstanceOf(CommentNotFoundError)
      await expect(post(db, ann, { target: other, parentId: outside.id, body: 'x' }, { sanitize, scope })).rejects.toBeInstanceOf(CommentValidationError)
      await removeTarget(db, moderator, other, { scope })
      expect(await getById(db, null, outside.id)).toMatchObject({ body: 'hi', status: 'published' })
    })

    it('is refused when it is not SQL', async () => {
      await expect(list(db, null, { target }, { scope: { tenant: 'a' } as never })).rejects.toMatchObject({ field: 'scope' })
    })
  })
})
