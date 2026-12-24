import type { Actor } from '@openprim/util/actor'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addPending, bothDatabases, everything, overlap, type TestDb } from './d1-harness.js'
import { pushSchema } from './push-schema.js'
import { setTerms, termsOf } from './records.js'
import { createTerm, deleteTerm, mergeTerm } from './terms.js'

const editor: Actor = { userId: 'editor', capabilities: ['taxonomy.manage', 'taxonomy.assign'] }

describe.each(await bothDatabases())('the terms of records on %s', (_name, { db, teardown }) => {
  beforeAll(() => pushSchema(db))
  afterAll(() => teardown())
  const make = (taxonomy: string, slug: string, parentId: string | null = null) => createTerm(db, editor, { taxonomy, slug, name: slug.toUpperCase(), parentId })
  const set = (entityId: string, termIds: string[], on: TestDb = db) => setTerms(on, editor, { entityType: 'post', entityId, termIds })
  const slugsOf = async (entityId: string) => (await termsOf(db, 'post', [entityId])).get(entityId)!.map(({ slug }) => slug)

  it('are replaced as a whole', async () => {
    const [b, a, tag] = [await make('category', 'b'), await make('category', 'a'), await make('tag', 'c')], child = await make('category', 'child', b.id)
    await set('post-1', [child.id, tag.id, b.id, a.id, a.id])
    await setTerms(db, editor, { entityType: 'product', entityId: 'post-1', termIds: [tag.id] })
    const all = await termsOf(db, 'post', ['post-2', 'post-1', 'post-1'])
    expect([...all]).toEqual([['post-2', []], ['post-1', [a, b, tag, child]]])

    await set('post-1', [tag.id.toUpperCase()])
    expect(await slugsOf('post-1')).toEqual(['c'])
    await set('post-1', [])
    expect(await slugsOf('post-1')).toEqual([])
    expect((await termsOf(db, 'product', ['post-1'])).get('post-1')).toEqual([tag])
    expect(await termsOf(db, 'post', [])).toEqual(new Map())
  })

  it('can belong to a record with any id', async () => {
    const term = await make('ids', 'a')
    const ids = [`it's "quoted"`, 'back\\slash', '__proto__', '42', 'schön']
    for (const id of ids) await set(id, [term.id])
    expect([...await termsOf(db, 'post', ids)]).toEqual(ids.map((id) => [id, [term]]))
    for (const id of ids) await set(id, [])
    expect([...await termsOf(db, 'post', ids)]).toEqual(ids.map((id) => [id, []]))
  })

  it('stay as they are when something is wrong', async () => {
    const term = await make('wrong', 'a'), pending = await addPending(db, { taxonomy: 'wrong', slug: 'pending' })
    await set('kept', [term.id])
    const before = await everything(db)
    await expect(setTerms(db, { userId: 'x', capabilities: ['taxonomy.manage'] }, { entityType: 'post', entityId: 'kept', termIds: [] })).rejects.toMatchObject({ name: 'PermissionDeniedError' })
    for (const id of [pending, crypto.randomUUID(), 'not-an-id']) await expect(set('kept', [term.id, id])).rejects.toMatchObject({ name: 'TermValidationError', field: 'termIds' })
    for (const id of ['', ' kept', 'x'.repeat(201)]) await expect(set(id, [term.id])).rejects.toMatchObject({ name: 'TermValidationError', field: 'entityId' })
    await expect(setTerms(db, editor, { entityType: '', entityId: 'kept', termIds: [] })).rejects.toMatchObject({ field: 'entityType' })
    expect(await everything(db)).toEqual(before)
  })

  describe('with somebody else at the same time', () => {
    it('are those of the last call, and not of both', async () => {
      const [old, a, b] = [await make('last', 'old'), await make('last', 'a'), await make('last', 'b')]
      await set('last', [old.id])
      await overlap(db, (on) => set('last', [a.id], on), (on) => set('last', [b.id], on))
      expect(await slugsOf('last')).toEqual(['b'])
    })

    it('do not have a term that is being deleted', async () => {
      const [gone, kept] = [await make('deleted', 'gone'), await make('deleted', 'kept')]
      await set('deleted', [kept.id])
      await expect(overlap(db, (on) => deleteTerm(on, editor, gone.id), (on) => set('deleted', [gone.id], on))).rejects.toMatchObject({ field: 'termIds' })
      expect(await slugsOf('deleted')).toEqual(['kept'])
    })

    it('lose a term that is deleted right after they get it', async () => {
      const [gone, kept] = [await make('deleted-after', 'gone'), await make('deleted-after', 'kept')]
      await overlap(db, (on) => set('deleted-after', [gone.id, kept.id], on), (on) => deleteTerm(on, editor, gone.id))
      expect(await slugsOf('deleted-after')).toEqual(['kept'])
    })

    it('lose a term also when it is being merged', async () => {
      const [from, into, other] = [await make('merged', 'from'), await make('merged', 'into'), await make('merged', 'other')]
      await set('merged', [from.id])
      await overlap(db, (on) => mergeTerm(on, editor, from.id, into.id), (on) => set('merged', [other.id], on))
      expect(await slugsOf('merged')).toEqual(['other'])
    })
  })
})
