import { eq, sql } from 'drizzle-orm'
import { pgTable, text, uuid } from 'drizzle-orm/pg-core'
import { together } from '@openprim/db/one-write'
import type { Actor } from '@openprim/util/actor'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addPending, bothDatabases, everything, overlap, type TestDb } from './d1-harness.js'
import { MAX_TERM_DEPTH, type TermRef } from './model.js'
import { pushSchema } from './push-schema.js'
import { setTerms, termsOf } from './records.js'
import { countTerms, createTerm, deleteTerm, listTerms, mergeTerm, updateTerm, type TermChange } from './terms.js'

const editor: Actor = { userId: 'editor', capabilities: ['taxonomy.manage', 'taxonomy.assign'] }
const stranger: Actor = { userId: 'stranger', capabilities: ['taxonomy.assign'] }
const posts = pgTable('counted_posts', { id: uuid('id').primaryKey(), state: text('state').notNull() })

describe.each(await bothDatabases())('terms on %s', (name, { db, teardown }) => {
  beforeAll(() => pushSchema(db))
  afterAll(() => teardown())
  const make = (taxonomy: string, slug: string, parentId: string | null = null, on: TestDb = db) =>
    createTerm(on, editor, { taxonomy, slug, name: slug.toUpperCase(), parentId })
  const tree = async (taxonomy: string) => (await listTerms(db, taxonomy)).map(({ slug, depth }) => `${depth} ${slug}`)
  const assign = (entityId: string, ...terms: TermRef[]) => setTerms(db, editor, { entityType: 'post', entityId, termIds: terms.map(({ id }) => id) })
  const slugsOf = async (entityId: string) => (await termsOf(db, 'post', [entityId])).get(entityId)!.map(({ slug }) => slug)

  it('lists parents before their children', async () => {
    const music = await make('category', 'music')
    expect(music).toEqual({ id: music.id, taxonomy: 'category', slug: 'music', name: 'MUSIC', parentId: null, depth: 0 })
    await make('category', 'jazz', music.id)
    await make('category', 'art')
    await make('tag', 'jazz')
    expect(await tree('category')).toEqual(['0 art', '0 music', '1 jazz'])
    expect(await tree('nothing')).toEqual([])
  })

  it('needs the right taxonomy.manage', async () => {
    const [a, b] = [await make('rights', 'a'), await make('rights', 'b')]
    for (const attempt of [
      () => createTerm(db, stranger, { taxonomy: 'rights', slug: 'x', name: 'X' }),
      () => updateTerm(db, stranger, a.id, { name: 'X' }),
      () => deleteTerm(db, stranger, a.id),
      () => mergeTerm(db, stranger, a.id, b.id),
    ]) await expect(attempt()).rejects.toMatchObject({ name: 'PermissionDeniedError' })
    expect(await listTerms(db, 'rights')).toEqual([a, b])
  })

  it('checks what it gets', async () => {
    const term = await createTerm(db, editor, { taxonomy: ' rules ', slug: ' one ', name: ' One ' })
    expect(term).toMatchObject({ taxonomy: 'rules', slug: 'one', name: 'One' })
    const create = (over: Partial<Record<'taxonomy' | 'slug' | 'name' | 'parentId', string>>) => createTerm(db, editor, { taxonomy: 'rules', slug: 'two', name: 'Two', ...over })
    await expect(create({ slug: 'one' })).rejects.toMatchObject({ name: 'TermConflictError', slug: 'one', parentId: null })
    for (const field of ['taxonomy', 'slug', 'name'] as const) {
      for (const value of ['', '  ', 'a\0b', '\ud83d', 5 as unknown as string]) await expect(create({ [field]: value })).rejects.toMatchObject({ name: 'TermValidationError', field })
    }
    await expect(create({ slug: 'x'.repeat(201) })).rejects.toMatchObject({ field: 'slug' })
    await expect(updateTerm(db, editor, term.id, { name: '' })).rejects.toMatchObject({ field: 'name' })
    await expect(updateTerm(db, editor, term.id, { slug: ' ' })).rejects.toMatchObject({ field: 'slug' })
    const elsewhere = await make('others', 'far')
    for (const parentId of [elsewhere.id, crypto.randomUUID(), 'not-an-id']) {
      await expect(create({ parentId })).rejects.toMatchObject({ name: 'TermValidationError', field: 'parentId' })
      await expect(updateTerm(db, editor, term.id, { parentId })).rejects.toMatchObject({ name: 'TermValidationError', field: 'parentId' })
    }
    for (const id of [crypto.randomUUID(), 'not-an-id', "' OR 1=1"]) {
      await expect(updateTerm(db, editor, id, { name: 'X' })).rejects.toMatchObject({ name: 'TermNotFoundError' })
      await expect(deleteTerm(db, editor, id)).rejects.toMatchObject({ name: 'TermNotFoundError' })
      await expect(mergeTerm(db, editor, id, term.id)).rejects.toMatchObject({ name: 'TermNotFoundError' })
    }
    expect(await listTerms(db, 'rules')).toEqual([term])
  })

  it('takes an id in capital letters', async () => {
    const term = await make('capitals', 'a')
    const child = await createTerm(db, editor, { taxonomy: 'capitals', slug: 'b', name: 'B', parentId: term.id.toUpperCase() })
    expect(child).toMatchObject({ parentId: term.id, depth: 1 })
    expect(await updateTerm(db, editor, term.id.toUpperCase(), { name: 'New' })).toMatchObject({ id: term.id, name: 'New' })
  })

  it('moves a term with everything below it', async () => {
    const [a, b] = [await make('move', 'a'), await make('move', 'b')]
    const child = await make('move', 'child', a.id)
    await make('move', 'grandchild', child.id)
    expect(await updateTerm(db, editor, a.id, { parentId: b.id, name: 'Moved' })).toMatchObject({ slug: 'a', name: 'Moved', parentId: b.id, depth: 1 })
    expect(await tree('move')).toEqual(['0 b', '1 a', '2 child', '3 grandchild'])
    for (const parentId of [a.id, child.id]) await expect(updateTerm(db, editor, a.id, { parentId })).rejects.toMatchObject({ name: 'TermCycleError' })
    await make('move', 'a')
    await expect(updateTerm(db, editor, a.id, { parentId: null })).rejects.toMatchObject({ name: 'TermConflictError' })
    await updateTerm(db, editor, a.id, { parentId: null, slug: 'again' })
    expect(await tree('move')).toEqual(['0 a', '0 b', '0 again', '1 child', '2 grandchild'])
  })

  it('stops at the deepest level', async () => {
    let last: TermRef | undefined
    for (let depth = 0; depth <= MAX_TERM_DEPTH; depth++) last = await make('deep', `level-${depth}`, last?.id ?? null)
    expect(last!.depth).toBe(MAX_TERM_DEPTH)
    await expect(make('deep', 'too-deep', last!.id)).rejects.toMatchObject({ field: 'depth' })
    const [top] = await listTerms(db, 'deep')
    await expect(updateTerm(db, editor, top!.id, { parentId: (await make('deep', 'other')).id })).rejects.toMatchObject({ field: 'depth' })
  })

  it('keeps a term with others below it, or moves them up', async () => {
    const top = await make('up', 'top'), middle = await make('up', 'middle', top.id)
    const same = await make('up', 'middle', middle.id), low = await make('up', 'low', same.id)
    await assign('post-up', middle, low)
    await expect(deleteTerm(db, editor, middle.id)).rejects.toMatchObject({ name: 'TermHasChildrenError' })

    const other = await make('up', 'other', top.id), clash = await make('up', 'other', middle.id)
    const before = await everything(db)
    await expect(deleteTerm(db, editor, middle.id, { children: 'moveUp' })).rejects.toMatchObject({ name: 'TermConflictError', slug: 'other', parentId: top.id })
    expect(await everything(db)).toEqual(before)
    await deleteTerm(db, editor, clash.id)

    await deleteTerm(db, editor, middle.id, { children: 'moveUp' })
    expect(await listTerms(db, 'up')).toEqual([top, { ...same, parentId: top.id, depth: 1 }, other, { ...low, depth: 2 }])
    expect(await slugsOf('post-up')).toEqual(['low'])

    await deleteTerm(db, editor, top.id, { children: 'moveUp' })
    expect(await tree('up')).toEqual(['0 middle', '0 other', '1 low'])
  })

  it('makes one term of two, with the records and the children of both', async () => {
    const [songs, music] = [await make('merge', 'songs'), await make('merge', 'music')]
    const old = await make('merge', 'old', songs.id), older = await make('merge', 'older', old.id), jazz = await make('merge', 'jazz', music.id)
    await assign('only-songs', songs)
    await assign('both', songs, music)
    await assign('neither', jazz)
    await setTerms(db, editor, { entityType: 'product', entityId: 'only-songs', termIds: [songs.id] })

    expect(await mergeTerm(db, editor, songs.id, music.id)).toEqual(music)
    expect(await listTerms(db, 'merge')).toEqual([music, jazz, { ...old, parentId: music.id }, older])
    expect([await slugsOf('only-songs'), await slugsOf('both'), await slugsOf('neither')]).toEqual([['music'], ['music'], ['jazz']])
    expect((await termsOf(db, 'product', ['only-songs'])).get('only-songs')).toEqual([music])

    // Into its own parent, where its slug gets free for a child with the same one.
    const twin = await make('merge', 'jazz', jazz.id)
    expect(await mergeTerm(db, editor, jazz.id, music.id)).toEqual(music)
    expect((await listTerms(db, 'merge')).find(({ id }) => id === twin.id)).toEqual({ ...twin, parentId: music.id, depth: 1 })
    expect(await slugsOf('neither')).toEqual(['music'])
  })

  it('changes nothing when it can not merge', async () => {
    const [from, into] = [await make('refuse', 'from'), await make('refuse', 'into')], far = await make('refuse-other', 'far')
    const child = await make('refuse', 'child', from.id)
    await assign('refused', from, child)
    const refused = async (attempt: () => Promise<unknown>, error: object) => {
      const before = await everything(db)
      await expect(attempt()).rejects.toMatchObject(error)
      expect(await everything(db)).toEqual(before)
    }
    const pending = await addPending(db, { taxonomy: 'refuse', slug: 'pending' })
    for (const id of [far.id, pending, crypto.randomUUID(), 'not-an-id']) await refused(() => mergeTerm(db, editor, from.id, id), { name: 'TermValidationError', field: 'intoId' })
    for (const id of [from.id, child.id]) await refused(() => mergeTerm(db, editor, from.id, id), { name: 'TermCycleError' })

    const same = await make('refuse', 'child', into.id)
    await refused(() => mergeTerm(db, editor, from.id, into.id), { name: 'TermConflictError', slug: 'child', parentId: into.id })
    await deleteTerm(db, editor, same.id)

    let last = into
    for (let depth = 1; depth <= MAX_TERM_DEPTH; depth++) last = await make('refuse', `level-${depth}`, last.id)
    await refused(() => mergeTerm(db, editor, from.id, last.id), { name: 'TermValidationError', field: 'depth' })

    const before = await everything(db)
    await expect(mergeTerm(db, editor, from.id, into.id, { onChange: () => [sql`INSERT INTO no_such_table VALUES (1)`] })).rejects.toThrow()
    expect(await everything(db)).toEqual(before)
    expect(await mergeTerm(db, editor, from.id, into.id)).toEqual(into)
  })

  it('counts the records of each term', async () => {
    const [a, b, none] = [await make('count', 'a'), await make('count', 'b'), await make('count', 'none')], other = await make('count-other', 'a')
    await db.execute(sql.raw(`CREATE TABLE counted_posts (id ${name === 'D1' ? 'text' : 'uuid'} PRIMARY KEY, state text NOT NULL)`))
    const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
    for (const [index, state] of ['open', 'open', 'hidden'].entries()) await db.execute(sql`INSERT INTO counted_posts (id, state) VALUES (${ids[index]}, ${state})`)
    await assign(ids[0]!, a, b, other)
    await assign(ids[1]!, a)
    await assign(ids[2]!, a, b)
    await setTerms(db, editor, { entityType: 'product', entityId: ids[0]!, termIds: [b.id, none.id] })

    const count = async (among?: Parameters<typeof countTerms>[1]['among']) => Object.fromEntries(await countTerms(db, { taxonomy: 'count', entityType: 'post', among }))
    expect(await count()).toEqual({ [a.id]: 3, [b.id]: 2, [none.id]: 0 })
    const open = { [a.id]: 2, [b.id]: 1, [none.id]: 0 }
    expect(await count(sql`SELECT id FROM counted_posts WHERE state = ${'open'}`)).toEqual(open)
    expect(await count(db.select({ id: posts.id }).from(posts).where(eq(posts.state, 'open')))).toEqual(open)
    expect(await countTerms(db, { taxonomy: 'nothing', entityType: 'post' })).toEqual(new Map())
  })

  it('tells about every term that changes, and saves your queries together with it', async () => {
    await db.execute(sql.raw('CREATE TABLE term_log (action text NOT NULL, term text NOT NULL)'))
    let seen: TermChange[] = []
    const onChange = (change: TermChange) => {
      seen.push(change)
      return [sql`INSERT INTO term_log (action, term) VALUES (${change.action}, ${change.id})`]
    }
    const told = () => {
      const changes = seen.map(({ action, before, after }) => ({ action, before, after }))
      seen = []
      return changes
    }
    const a = await createTerm(db, editor, { taxonomy: 'told', slug: 'a', name: 'A' }, { onChange })
    expect(seen).toMatchObject([{ type: 'told', id: a.id, userId: 'editor', at: expect.any(Date) as Date }])
    expect(told()).toEqual([{ action: 'term.created', before: null, after: a }])

    const b = await make('told', 'b'), child = await make('told', 'child', a.id)
    const moved = await updateTerm(db, editor, a.id, { parentId: b.id }, { onChange }), deeper = { ...child, depth: 2 }
    expect(told()).toEqual([{ action: 'term.updated', before: a, after: moved }, { action: 'term.updated', before: child, after: deeper }])
    await updateTerm(db, editor, a.id, { name: 'A' }, { onChange })
    expect(told()).toEqual([])

    await mergeTerm(db, editor, a.id, b.id, { onChange })
    const under = { ...child, parentId: b.id }
    expect(told()).toEqual([{ action: 'term.updated', before: deeper, after: under }, { action: 'term.removed', before: moved, after: null }])
    await deleteTerm(db, editor, b.id, { children: 'moveUp', onChange })
    expect(told()).toEqual([{ action: 'term.updated', before: under, after: { ...under, parentId: null, depth: 0 } }, { action: 'term.removed', before: b, after: null }])

    const failing = { onChange: () => [sql`INSERT INTO no_such_table VALUES (1)`] }
    await expect(createTerm(db, editor, { taxonomy: 'told', slug: 'lost', name: 'Lost' }, failing)).rejects.toThrow()
    await expect(deleteTerm(db, editor, child.id, failing)).rejects.toThrow()
    expect(await tree('told')).toEqual(['0 child'])
    expect(await db.execute(sql`SELECT action FROM term_log`)).toHaveLength(7)
  })

  it('does not show or take a term of an import that is not published yet', async () => {
    const parent = await make('import', 'parent'), top = await addPending(db, { taxonomy: 'import', slug: 'top' })
    const below = await addPending(db, { taxonomy: 'import', slug: 'below', parentId: parent.id, depth: 1 })
    expect(await listTerms(db, 'import')).toEqual([parent])
    expect([...(await countTerms(db, { taxonomy: 'import', entityType: 'post' })).keys()]).toEqual([parent.id])
    await expect(updateTerm(db, editor, top, { name: 'X' })).rejects.toMatchObject({ name: 'TermNotFoundError' })
    await expect(deleteTerm(db, editor, top)).rejects.toMatchObject({ name: 'TermNotFoundError' })
    await expect(mergeTerm(db, editor, top, parent.id)).rejects.toMatchObject({ name: 'TermNotFoundError' })
    await expect(make('import', 'child', top)).rejects.toMatchObject({ field: 'parentId' })
    await expect(updateTerm(db, editor, parent.id, { parentId: top })).rejects.toMatchObject({ field: 'parentId' })

    // It has an address and a parent all the same.
    await expect(make('import', 'top')).rejects.toMatchObject({ name: 'TermConflictError' })
    await expect(deleteTerm(db, editor, parent.id)).rejects.toMatchObject({ name: 'TermHasChildrenError' })
    const seen: string[] = []
    await deleteTerm(db, editor, parent.id, { children: 'moveUp', onChange: ({ id }) => { seen.push(id); return [] } })
    expect(seen).toEqual([parent.id])
    expect(await db.execute(sql`SELECT parent_id, depth FROM taxonomy_terms WHERE id = ${below}`)).toEqual([{ parent_id: null, depth: 0 }])
  })

  it('moves very many terms at once', async () => {
    const [from, into] = [await make('many', 'from'), await make('many', 'into')], top = await make('many', 'top')
    const ids = Array.from({ length: 250 }, () => crypto.randomUUID())
    for (const id of ids) await db.execute(sql`INSERT INTO taxonomy_terms (id, taxonomy, slug, name, parent_id, depth, created_at) VALUES (${id}, 'many', ${id}, 'Child', ${from.id}, 1, ${new Date().toISOString()})`)
    await updateTerm(db, editor, from.id, { parentId: top.id })
    await mergeTerm(db, editor, from.id, into.id)
    const children = (await listTerms(db, 'many')).filter(({ parentId }) => parentId === into.id)
    expect(children).toHaveLength(250)
    expect(new Set(children.map(({ depth }) => depth))).toEqual(new Set([1]))
  })

  describe('with somebody else at the same time', () => {
    it('can not make a circle with two moves', async () => {
      const [a, b] = [await make('race', 'a'), await make('race', 'b')]
      await expect(overlap(db, (on) => updateTerm(on, editor, a.id, { parentId: b.id }), (on) => updateTerm(on, editor, b.id, { parentId: a.id })))
        .rejects.toMatchObject({ name: 'TermCycleError' })
      expect(await tree('race')).toEqual(['0 b', '1 a'])

      const [c, d] = [await make('race', 'c'), await make('race', 'd')]
      const results = await Promise.allSettled([updateTerm(db, editor, c.id, { parentId: d.id }), updateTerm(db, editor, d.id, { parentId: c.id })])
      expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
    })

    it('keeps the new name when the slug changes', async () => {
      const term = await make('both-edits', 'old')
      await overlap(db, (on) => updateTerm(on, editor, term.id, { name: 'New' }), (on) => updateTerm(on, editor, term.id, { slug: 'new' }))
      expect(await listTerms(db, 'both-edits')).toEqual([{ ...term, slug: 'new', name: 'New' }])
    })

    it('gives a slug to one of two new terms', async () => {
      await expect(overlap(db, (on) => make('twice', 'same', null, on), (on) => make('twice', 'same', null, on))).rejects.toMatchObject({ name: 'TermConflictError' })
      expect(await tree('twice')).toEqual(['0 same'])
    })

    it('does not put a term below one that is being deleted', async () => {
      const parent = await make('gone', 'parent')
      await expect(overlap(db, (on) => deleteTerm(on, editor, parent.id), (on) => make('gone', 'child', parent.id, on))).rejects.toMatchObject({ field: 'parentId' })
    })

    it('merges the record that gets the term just now', async () => {
      const [from, into] = [await make('late', 'from'), await make('late', 'into')]
      await overlap(db, (on) => setTerms(on, editor, { entityType: 'post', entityId: 'late', termIds: [from.id] }), (on) => mergeTerm(on, editor, from.id, into.id))
      expect(await slugsOf('late')).toEqual(['into'])
    })
  })

  it('is a part of a larger write', async () => {
    const attempt = together(db, async (all) => {
      await createTerm(all, editor, { taxonomy: 'part-one', slug: 'a', name: 'A' })
      await createTerm(all, editor, { taxonomy: 'part-two', slug: 'a', name: 'A' })
      throw new Error('stop')
    })
    await expect(attempt).rejects.toThrow('stop')
    expect([await tree('part-one'), await tree('part-two')]).toEqual([[], []])
    await together(db, async (all) => {
      await createTerm(all, editor, { taxonomy: 'part-one', slug: 'a', name: 'A' })
      await createTerm(all, editor, { taxonomy: 'part-two', slug: 'a', name: 'A' })
    })
    expect([await tree('part-one'), await tree('part-two')]).toEqual([['0 a'], ['0 a']])
  })
})
