import { sql, type SQLWrapper } from 'drizzle-orm'
import { startD1 } from '@tooling/vitest-config/d1'
import { createPgliteClient } from '@openprim/db/pglite'
import { createD1Client } from '@openprim/db/sqlite/d1'
import { describe, expect, it, vi } from 'vitest'
import {
  buildCommentAggregateSubquery,
  commentAggregateKey,
  comments,
  commentsD1Sql,
  commentsTableSql,
  countCommentsByTargets,
  type Actor,
  type CommentTarget,
} from './index.js'

interface TestDatabase {
  execute(query: SQLWrapper): PromiseLike<unknown>
}

interface TestFixture {
  db: TestDatabase
  close(): Promise<void>
}

const postType = 'blog'
const published: CommentTarget = { type: postType, id: 'with-comments' }
const denied: CommentTarget = { type: postType, id: 'foreign' }
const missing: CommentTarget = { type: postType, id: 'not-found' }
const otherType: CommentTarget = { type: 'page', id: published.id }
const special: CommentTarget = { type: '__proto__', id: '\'"same-id' }
const scope = sql`${comments.targetId} <> ${denied.id}`
const reader: Actor = { userId: 'reader', capabilities: [] }
const moderator: Actor = { userId: 'moderator', capabilities: ['comments.moderate'] }

const noComments = { published: 0, pending: 0, total: 0 }

async function postgresFixture(): Promise<TestFixture> {
  const db = createPgliteClient()
  try {
    await db.$client.exec(commentsTableSql())
    return { db, close: () => db.$client.close() }
  } catch (error) {
    await db.$client.close()
    throw error
  }
}

async function d1Fixture(): Promise<TestFixture> {
  const { binding, stop } = await startD1(commentsD1Sql())
  return { db: createD1Client(binding), close: stop }
}

async function seed(db: TestDatabase): Promise<void> {
  const entries = [
    [published, 'published'],
    [published, 'pending'],
    [published, 'pending'],
    [published, 'spam'],
    [published, 'trashed'],
    [denied, 'published'],
    [denied, 'published'],
    [otherType, 'published'],
    [otherType, 'published'],
    [special, 'published'],
  ] as const
  const values = entries.map(([target, status], index) => sql`
    (${`comment-${index}`}, ${target.type}, ${target.id}, 'guest', ${status}, 1, '2026-01-01T00:00:00.000Z')
  `)
  await db.execute(sql`
    INSERT INTO comments (id, target_type, target_id, author_kind, status, created_at_ms, created_at)
    VALUES ${sql.join(values, sql`, `)}
  `)
}

describe('comment aggregate input', () => {
  it('encodes exact pairs without collisions and rejects malformed identifiers', () => {
    expect(commentAggregateKey(special)).toBe(JSON.stringify([special.type, special.id]))
    expect(commentAggregateKey(published)).not.toBe(commentAggregateKey(otherType))
    expect(() => commentAggregateKey({ ...published, id: ' ' })).toThrowError(
      expect.objectContaining({ code: 'COMMENT_VALIDATION' }),
    )
  })

  it('rejects unsafe input before I/O and does no work for an empty batch', async () => {
    const db = { execute: vi.fn() }
    await expect(countCommentsByTargets(db, reader, [], { scope })).resolves.toEqual({})
    await expect(countCommentsByTargets(db, reader, [published], {} as never)).rejects.toMatchObject({
      code: 'COMMENT_VALIDATION', field: 'scope',
    })
    await expect(countCommentsByTargets(db, reader, [published], { scope: 'TRUE' } as never)).rejects.toMatchObject({
      code: 'COMMENT_VALIDATION', field: 'scope',
    })
    await expect(countCommentsByTargets(db, reader, [published], { scope: sql.empty() })).rejects.toMatchObject({
      code: 'COMMENT_VALIDATION', field: 'scope',
    })
    await expect(countCommentsByTargets(db, reader, Array(101).fill(published), { scope })).rejects.toMatchObject({
      code: 'COMMENT_VALIDATION', field: 'targets',
    })
    expect(db.execute).not.toHaveBeenCalled()
    expect(() => buildCommentAggregateSubquery(postType, reader, {} as never)).toThrowError(
      expect.objectContaining({ code: 'COMMENT_VALIDATION', field: 'scope' }),
    )
    expect(() => buildCommentAggregateSubquery('', reader, { scope })).toThrowError(
      expect.objectContaining({ code: 'COMMENT_VALIDATION', field: 'targetType' }),
    )
  })
})

describe.each([
  ['Postgres', postgresFixture],
  ['D1', d1Fixture],
] as const)('%s aggregate contract', (_, makeFixture) => {
  it('counts an exact bounded set in one query and applies scope and actor visibility', async () => {
    const { db, close } = await makeFixture()
    try {
      await seed(db)
      const trackedDb = { execute: vi.fn((query: SQLWrapper) => db.execute(query)) }
      const one = await countCommentsByTargets(trackedDb, reader, [published], { scope })
      expect(one).toEqual({ [commentAggregateKey(published)]: { published: 1, pending: 0, total: 1 } })
      expect(trackedDb.execute).toHaveBeenCalledTimes(1)

      trackedDb.execute.mockClear()
      const targets = [
        published, denied, missing, otherType, special, published,
        ...Array.from({ length: 94 }, (_, i) => ({ type: postType, id: `unknown-${i}` })),
      ]
      const result = await countCommentsByTargets(trackedDb, moderator, targets, { scope })
      expect(trackedDb.execute).toHaveBeenCalledTimes(1)
      expect(Object.keys(result)).toHaveLength(99)
      expect(result[commentAggregateKey(published)]).toEqual({ published: 1, pending: 2, total: 3 })
      expect(result[commentAggregateKey(denied)]).toEqual(noComments)
      expect(result[commentAggregateKey(missing)]).toEqual(noComments)
      expect(result[commentAggregateKey(otherType)]).toEqual({ published: 2, pending: 0, total: 2 })
      expect(result[commentAggregateKey(special)]).toEqual({ published: 1, pending: 0, total: 1 })
      expect(result[commentAggregateKey(targets.at(-1)!)]).toEqual(noComments)
    } finally {
      await close()
    }
  })

  it('joins an actor-scoped grouped subquery before ordering and pagination', async () => {
    const { db, close } = await makeFixture()
    try {
      await seed(db)
      await db.execute(sql`CREATE TABLE aggregate_visible_targets (id text PRIMARY KEY, visible integer NOT NULL)`)
      await db.execute(sql`INSERT INTO aggregate_visible_targets VALUES (${published.id}, 1), (${denied.id}, 0), (${missing.id}, 1)`)

      async function page(actor: Actor, offset: number, commentScope = scope): Promise<unknown> {
        const { query, alias, columns } = buildCommentAggregateSubquery(postType, actor, { scope: commentScope })
        const joinedTable = sql.identifier(alias)
        const targetId = sql`${joinedTable}.${sql.identifier(columns.targetId)}`
        const total = sql`COALESCE(${joinedTable}.${sql.identifier(columns.total)}, 0)`
        const result = await db.execute(sql`
          SELECT t.id, CAST(${total} AS TEXT) AS total
          FROM aggregate_visible_targets AS t
          LEFT JOIN (${query}) AS ${joinedTable} ON ${targetId} = t.id
          WHERE t.visible = 1
          ORDER BY ${total} DESC, t.id
          LIMIT 1 OFFSET ${offset}
        `)
        expect(alias).toBe('comment_aggregates')
        expect(columns).toEqual({
          targetId: 'target_id', published: 'published_count', pending: 'pending_count', total: 'total_count',
        })
        return Array.isArray(result) ? result : (result as { rows: unknown }).rows
      }

      await expect(page(reader, 0)).resolves.toEqual([{ id: published.id, total: '1' }])
      await expect(page(moderator, 0)).resolves.toEqual([{ id: published.id, total: '3' }])
      await expect(page(moderator, 1)).resolves.toEqual([{ id: missing.id, total: '0' }])
      await expect(page(moderator, 2)).resolves.toEqual([])
      await expect(page(moderator, 1, sql`1 = 0`)).resolves.toEqual([{ id: published.id, total: '0' }])
    } finally {
      await close()
    }
  })
})
