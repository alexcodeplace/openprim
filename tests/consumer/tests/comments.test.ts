/**
 * Exercises comments through the package exports, against the table created by commentsTableSql.
 */
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { sql } from 'drizzle-orm'
import { expect, it, onTestFinished } from 'vitest'
import type { Querier } from '@openprim/db'
import {
  comments, commentsSchema, commentsTableSql, count, edit, getById, isCommentError, list, post, remove, setStatus, type Actor, type CommentsSchema,
} from '@openprim/comments'

const target = { type: 'post', id: 'consumer-p1' }
const author: Actor = { userId: 'u1', capabilities: [] }
const moderator: Actor = { userId: 'consumer-openprim', capabilities: ['comments.moderate'] }
const text = { sanitize: (raw: string) => raw.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/</g, '&lt;') }

it('takes comments, shows them after review and removes them', async () => {
  const client = new PGlite()
  onTestFinished(() => client.close())
  await client.exec(commentsTableSql())
  const db = drizzle(client, { schema: commentsSchema }) as unknown as Querier<CommentsSchema>

  const comment = await post(db, author, { target, body: '<script>alert(1)</script>hi' }, text)
  expect(comment).toMatchObject({ status: 'pending', bodyHtml: 'hi', author: { kind: 'user', userId: 'u1' } })
  expect((await list(db, null, { target })).items).toEqual([])
  expect((await list(db, moderator, {})).items).toHaveLength(1)
  await expect(setStatus(db, author, comment.id, 'published')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
  await setStatus(db, moderator, comment.id, 'published')

  const guest = await post(db, null, { target, body: 'me too', parentId: comment.id, guest: { name: 'Bob', email: 'bob@secret.com' } }, text)
  await expect(edit(db, author, guest.id, 'mine now', text)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
  await setStatus(db, moderator, guest.id, 'published')
  const page = await list(db, null, { target, withTotal: true })
  expect(page).toMatchObject({ total: 2, items: [{ depth: 0 }, { depth: 1, parentId: comment.id }], nextCursor: null })
  expect(JSON.stringify(page)).not.toContain('bob@secret.com')

  await remove(db, author, comment.id)
  expect(await getById(db, moderator, comment.id)).toMatchObject({ body: '', status: 'trashed' })
  expect(await count(db, target)).toBe(1)
  expect(isCommentError(await post(db, author, { target, body: '' }, text).catch((error: unknown) => error))).toBe(true)

  await db.execute(sql`DROP TABLE comments`)
  await expect(db.select().from(comments).limit(1)).rejects.toThrow()
})
