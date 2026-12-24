import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'
import { pushSchema } from './migrate.js'
import { commentsSchema, type CommentsSchema } from './schema.js'
import { getById, list, post, remove, removeTarget } from './store.js'

// A real PostgreSQL with a pool of connections, because the two changes have to wait for each other.
let pg: Awaited<ReturnType<typeof startNativeProofDatabase<CommentsSchema>>>
beforeAll(async () => { pg = await startNativeProofDatabase(commentsSchema, (db) => pushSchema(db)) }, 120_000)
afterAll(async () => { await pg?.stop() }, 30_000)

const target = { type: 'post', id: 'p1' }
const ann = { userId: 'ann', capabilities: [] }, moderator = { userId: 'mod', capabilities: ['comments.moderate'] }
const guest = { name: 'Bob' }, text = { sanitize: (raw: string) => raw }
const somebodyWaits = () => vi.waitFor(async () => {
  const { rows } = await pg.pool.query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock'")
  expect(rows).toHaveLength(1)
}, 10_000)

it('keeps the place of a comment when a reply is being saved while it is removed', async () => {
  const parent = await post(pg.db, ann, { target, body: 'parent' }, text)
  let removed: Promise<void> | undefined
  const reply = await pg.db.transaction(async (tx) => {
    const saved = await post(tx, null, { target, parentId: parent.id, guest, body: 'reply' }, text)
    removed = remove(pg.db, ann, parent.id)
    removed.catch(() => undefined) // checked below
    await somebodyWaits()
    return saved
  })
  await removed
  expect(await getById(pg.db, moderator, parent.id)).toMatchObject({ body: '', status: 'trashed' })
  expect(await getById(pg.db, moderator, reply.id)).toMatchObject({ body: 'reply', parentId: parent.id })
})

it('deletes a reply too that is being saved while everything on its record is deleted', async () => {
  const record = { type: 'post', id: 'deleted' }
  const parent = await post(pg.db, ann, { target: record, body: 'parent' }, text)
  const told: (string | undefined)[] = []
  let removed: Promise<void> | undefined
  await pg.db.transaction(async (tx) => {
    await post(tx, null, { target: record, parentId: parent.id, guest, body: 'reply' }, text)
    removed = removeTarget(pg.db, moderator, record, { onChange: ({ before }) => { told.push(before?.body); return [] } })
    removed.catch(() => undefined) // checked below
    await somebodyWaits()
  })
  await removed
  const left = await list(pg.db, moderator, { target: record, status: ['pending', 'published', 'spam', 'trashed'] })
  expect(left.items).toEqual([])
  expect(told.sort()).toEqual(['parent', 'reply'])
})

it('refuses a client without transactions, and changes nothing', async () => {
  const kept = await post(pg.db, ann, { target: { type: 'post', id: 'kept' }, body: 'kept' }, text)
  const queryOnly = new Proxy(pg.db, { get: (db, name) => name === 'transaction' ? undefined : Reflect.get(db, name) })
  for (const change of [() => remove(queryOnly, ann, kept.id), () => removeTarget(queryOnly, moderator, kept.target), () => post(queryOnly, ann, { target, body: 'x' }, text)]) {
    await expect(change()).rejects.toThrow('neon(url, schema)')
  }
  expect(await getById(pg.db, moderator, kept.id)).toEqual(kept)
})
