import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'
import { pushSchema } from './migrate.js'
import { commentsSchema, type CommentsSchema } from './schema.js'
import { getById, listForModeration, post, remove, removeTarget } from './store.js'

// A real PostgreSQL with a pool of connections, because the two changes have to wait for each other.
let pg: Awaited<ReturnType<typeof startNativeProofDatabase<CommentsSchema>>>
beforeAll(async () => { pg = await startNativeProofDatabase(commentsSchema, (db) => pushSchema(db)) }, 120_000)
afterAll(async () => { await pg?.stop() }, 30_000)

const target = { type: 'post', id: 'p1' }
const ann = { id: 'ann' }, moderator = { id: 'mod', canModerate: true }
const text = (raw: string) => raw
const somebodyWaits = () => vi.waitFor(async () => {
  const { rows } = await pg.pool.query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock'")
  expect(rows).toHaveLength(1)
}, 10_000)

it('keeps the place of a comment when a reply is being saved while it is removed', async () => {
  const parent = await post(pg.db, { target, author: { kind: 'user', userId: 'ann' }, body: 'parent' }, ann, text)
  let removed: Promise<void> | undefined
  const reply = await pg.db.transaction(async (tx) => {
    const saved = await post(tx, { target, parentId: parent.id, author: { kind: 'guest', name: 'Bob' }, body: 'reply' }, null, text)
    removed = remove(pg.db, parent.id, ann)
    removed.catch(() => undefined) // checked below
    await somebodyWaits()
    return saved
  })
  await removed
  expect(await getById(pg.db, parent.id, moderator)).toMatchObject({ body: '', status: 'trashed' })
  expect(await getById(pg.db, reply.id, moderator)).toMatchObject({ body: 'reply', parentId: parent.id })
})

it('deletes a reply too that is being saved while everything on its record is deleted', async () => {
  const record = { type: 'post', id: 'deleted' }
  const parent = await post(pg.db, { target: record, author: { kind: 'user', userId: 'ann' }, body: 'parent' }, ann, text)
  let removed: Promise<void> | undefined
  await pg.db.transaction(async (tx) => {
    await post(tx, { target: record, parentId: parent.id, author: { kind: 'guest', name: 'Bob' }, body: 'reply' }, null, text)
    removed = removeTarget(pg.db, record, moderator)
    removed.catch(() => undefined) // checked below
    await somebodyWaits()
  })
  await removed
  const left = await listForModeration(pg.db, { status: ['pending', 'published', 'spam', 'trashed'] }, moderator)
  expect(left.items.filter(({ target: { id } }) => id === record.id)).toEqual([])
})
