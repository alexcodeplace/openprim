import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { sql } from 'drizzle-orm'
import type { Actor } from '@openprim/util/actor'
import { bothDatabases } from './d1-harness.js'
import { createEntry, getEntry } from './entries.js'
import { registerContentTypes } from './register.js'
import { readRows } from './rows.js'
import { pushSchema } from './tables.js'
import { createTerm, deleteTerm, listTerms, MAX_TERM_DEPTH, updateTerm, type TermChange, type TermRef } from './taxonomy.js'

const manager: Actor = { userId: 'manager', capabilities: ['content.manageTerms', 'post.create', 'post.read', 'post.editOwn', 'post.manageTerms'] }

describe.each(await bothDatabases())('terms on %s', (_name, { db, stop }) => {
  beforeAll(async () => {
    await pushSchema(db)
    await registerContentTypes(db, [{ key: 'post', name: 'Post', public: true, taxonomies: ['topic'] }])
  })
  afterAll(() => stop())
  const make = (taxonomy: string, slug: string, parentId: string | null = null) => createTerm(db, manager, { taxonomy, slug, name: slug.toUpperCase(), parentId })
  const tree = async (taxonomy: string) => (await listTerms(db, taxonomy)).map(({ slug, depth }) => `${depth} ${slug}`)

  it('lists parents before their children', async () => {
    const music = await make('category', 'music')
    await make('category', 'jazz', music.id)
    await make('category', 'art')
    await make('tag', 'jazz')
    expect(await tree('category')).toEqual(['0 art', '0 music', '1 jazz'])
    expect(await tree('nothing')).toEqual([])
  })

  it('needs the right content.manageTerms, a name and an address of its own', async () => {
    const term = await make('rules', 'one')
    const stranger: Actor = { userId: 'stranger', capabilities: [] }
    for (const attempt of [() => createTerm(db, stranger, { taxonomy: 'rules', slug: 'x', name: 'X' }), () => updateTerm(db, stranger, term.id, { name: 'X' }), () => deleteTerm(db, stranger, term.id)]) {
      await expect(attempt()).rejects.toMatchObject({ name: 'PermissionDeniedError' })
    }
    await expect(make('rules', 'one')).rejects.toMatchObject({ name: 'TermConflictError' })
    await expect(createTerm(db, manager, { taxonomy: 'rules', slug: ' ', name: 'X' })).rejects.toMatchObject({ field: 'slug' })
    await expect(updateTerm(db, manager, term.id, { name: '' })).rejects.toMatchObject({ field: 'name' })
    await expect(updateTerm(db, manager, crypto.randomUUID(), { name: 'X' })).rejects.toMatchObject({ name: 'TermNotFoundError' })
    await expect(deleteTerm(db, manager, 'not-an-id')).rejects.toMatchObject({ name: 'TermNotFoundError' })
    await expect(make('rules', 'two', (await make('others', 'far')).id)).rejects.toMatchObject({ field: 'parentId' })
    expect(await tree('rules')).toEqual(['0 one'])
  })

  it('moves a term with everything below it', async () => {
    const [a, b] = [await make('move', 'a'), await make('move', 'b')]
    const child = await make('move', 'child', a.id)
    await make('move', 'grandchild', child.id)
    expect(await updateTerm(db, manager, a.id, { parentId: b.id, name: 'Moved' })).toMatchObject({ name: 'Moved', depth: 1 })
    expect(await tree('move')).toEqual(['0 b', '1 a', '2 child', '3 grandchild'])
    for (const parentId of [a.id, child.id]) await expect(updateTerm(db, manager, a.id, { parentId })).rejects.toMatchObject({ name: 'TermCycleError' })
    await updateTerm(db, manager, a.id, { parentId: null })
    expect(await tree('move')).toEqual(['0 b', '0 a', '1 child', '2 grandchild'])
  })

  it('stops at the deepest level', async () => {
    let last: TermRef | undefined
    for (let depth = 0; depth <= MAX_TERM_DEPTH; depth++) last = await make('deep', `level-${depth}`, last?.id ?? null)
    await expect(make('deep', 'too-deep', last!.id)).rejects.toMatchObject({ field: 'depth' })
    const [top] = await listTerms(db, 'deep')
    await expect(updateTerm(db, manager, top!.id, { parentId: (await make('deep', 'other')).id })).rejects.toMatchObject({ field: 'depth' })
  })

  it('can not make a circle with two moves at once', async () => {
    const [a, b] = [await make('race', 'a'), await make('race', 'b')]
    const results = await Promise.allSettled([updateTerm(db, manager, a.id, { parentId: b.id }), updateTerm(db, manager, b.id, { parentId: a.id })])
    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
  })

  it('takes a deleted term off its entries, but keeps one with others below it', async () => {
    const parent = await make('topic', 'parent'), child = await make('topic', 'child', parent.id)
    const entry = await createEntry(db, manager, { type: 'post', slug: 'with-term', title: 'T', body: '', termIds: [child.id] }, { sanitize: (html) => html })
    expect(entry.terms).toEqual([child])
    await expect(deleteTerm(db, manager, parent.id)).rejects.toMatchObject({ name: 'TermHasChildrenError' })
    await deleteTerm(db, manager, child.id)
    expect((await getEntry(db, manager, { id: entry.id }))?.terms).toEqual([])
    await deleteTerm(db, manager, parent.id)
    expect(await tree('topic')).toEqual([])
  })

  it('tells the app about every change', async () => {
    await db.execute(sql.raw('CREATE TABLE IF NOT EXISTS term_audit (action TEXT NOT NULL, who TEXT NOT NULL)'))
    const onChange = ({ action, userId }: TermChange) => [sql`INSERT INTO term_audit (action, who) VALUES (${action}, ${userId})`]
    const term = await createTerm(db, manager, { taxonomy: 'told', slug: 'a', name: 'A' }, { onChange })
    await updateTerm(db, manager, term.id, { name: 'B' }, { onChange })
    await deleteTerm(db, manager, term.id, { onChange })
    expect(await readRows(db, sql`SELECT action, who FROM term_audit`)).toEqual(['created', 'updated', 'removed'].map((what) => ({ action: `term.${what}`, who: 'manager' })))
  })
})
