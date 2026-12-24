import { eq, sql } from 'drizzle-orm'
import { writeOnce } from '@openprim/db/one-write'
import type { Actor } from '@openprim/util/actor'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addPending, bothDatabases } from './d1-harness.js'
import { planTerms, readArchiveTerm, termWrites, type ArchiveMode } from './migrate.js'
import { MAX_TERM_DEPTH, type TermRef } from './model.js'
import { pushSchema } from './push-schema.js'
import { taxonomyTerms } from './schema.js'
import { termsLock, termsUnchanged } from './sql.js'
import { createTerm, listTerms } from './terms.js'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const term = (n: number, slug: string, parent: number | null = null, depth = 0, taxonomy = 'category'): TermRef =>
  ({ id: id(n), taxonomy, slug, name: slug.toUpperCase(), parentId: parent === null ? null : id(parent), depth })
const plan = (wanted: readonly TermRef[], current: Parameters<typeof planTerms>[1], mode: ArchiveMode) => planTerms(new Map(wanted.map((each) => [each.id, each])), current, mode)
const nothing = { create: [], change: [], moved: [] }

describe('readArchiveTerm', () => {
  it('reads a term', () => {
    expect(readArchiveTerm({ ...term(1, 'music', 2, 1), extra: true })).toEqual(term(1, 'music', 2, 1))
    expect(readArchiveTerm({ id: 'ABCDEF00-0000-4000-8000-000000000001', taxonomy: 'tag', slug: ' live ', name: 'Live' }))
      .toEqual({ id: 'abcdef00-0000-4000-8000-000000000001', taxonomy: 'tag', slug: 'live', name: 'Live', parentId: null, depth: 0 })
  })

  it.each([
    null, 'music', {}, { ...term(1, 'music'), id: 'one' }, { ...term(1, 'music'), id: undefined }, { ...term(1, 'music'), taxonomy: 7 }, { ...term(1, 'music'), slug: ' ' },
    { ...term(1, 'music'), slug: 'x'.repeat(201) }, { ...term(1, 'music'), name: 'a\0b' }, { ...term(1, 'music'), name: null }, { ...term(1, 'music'), parentId: 'two' }, { ...term(1, 'music'), parentId: 2 },
  ])('is null for something else', (value) => {
    expect(readArchiveTerm(value)).toBeNull()
  })
})

describe('planTerms', () => {
  it('adds what is missing, parents first and with their real depth', () => {
    const { create, change, moved, idFor, problems } = plan([term(3, 'live', 2, 9), term(2, 'jazz', 1, 9), term(1, 'music')], [], 'merge')
    expect(create).toEqual([term(1, 'music'), term(2, 'jazz', 1, 1), term(3, 'live', 2, 2)])
    expect({ change, moved, problems }).toEqual({ change: [], moved: [], problems: new Map() })
    expect(Object.fromEntries(idFor)).toEqual({ [id(1)]: id(1), [id(2)]: id(2), [id(3)]: id(3) })
  })

  it.each(['merge', 'replace'] as const)('uses a term that is here under another id, with %s', (mode) => {
    const { create, idFor, problems } = plan([term(1, 'music'), term(2, 'jazz', 1, 1), term(3, 'new', 2, 2)], [term(11, 'music'), term(12, 'jazz', 11, 1)], mode)
    expect(create).toEqual([term(3, 'new', 12, 2)])
    expect(Object.fromEntries(idFor)).toEqual({ [id(1)]: id(11), [id(2)]: id(12), [id(3)]: id(3) })
    expect(problems.size).toBe(0)
  })

  it('leaves a term with another name as it is with merge, and takes it back with replace', () => {
    const here = { ...term(1, 'changed'), name: 'Changed' }
    expect(plan([term(1, 'music')], [here], 'merge')).toMatchObject(nothing)
    expect(plan([term(1, 'music')], [here], 'replace')).toMatchObject({ ...nothing, change: [term(1, 'music')] })
    expect(plan([term(1, 'music')], [term(1, 'music')], 'replace')).toMatchObject(nothing)
  })

  it('takes along what is below a term that moves back, new terms too', () => {
    const here = [term(1, 'music'), term(2, 'jazz'), term(3, 'bebop', 2, 1)]
    const { create, change, moved } = plan([term(1, 'music'), term(2, 'jazz', 1, 1), term(4, 'new', 3, 2)], here, 'replace')
    expect(change).toEqual([term(2, 'jazz', 1, 1)])
    expect(moved).toEqual([term(3, 'bebop', 2, 2)])
    expect(create).toEqual([term(4, 'new', 3, 3)])
  })

  const chain = Array.from({ length: MAX_TERM_DEPTH + 2 }, (_, n) => term(n + 1, `level-${n}`, n === 0 ? null : n, n))
  it('puts a new term below one that moves up from the deepest level', () => {
    const { create, change, moved, problems } = plan([term(6, 'level-5'), term(8, 'new', 7, 2)], chain.slice(0, 7), 'replace')
    expect({ create, change, moved }).toEqual({ create: [term(8, 'new', 7, 2)], change: [term(6, 'level-5')], moved: [term(7, 'level-6', 6, 1)] })
    expect(problems).toEqual(new Map())
    expect(plan([term(8, 'new', 7, 7)], chain.slice(0, 7), 'replace').problems.get(id(8))).toMatch(/deeper than 6/)
  })

  it.each<[string, TermRef[], TermRef[], ArchiveMode, number, RegExp]>([
    ['its parent is nowhere', [term(1, 'a', 9, 1)], [], 'merge', 1, /parent is not in the archive/],
    ['its parent can not be restored', [term(1, 'a', 9, 1), term(2, 'b', 1, 2)], [], 'merge', 2, /^its parent: /],
    ['its parent is in another taxonomy', [term(1, 'a', 2, 1), term(2, 'b', null, 0, 'tag')], [], 'merge', 1, /another taxonomy/],
    ['its id is a term of another taxonomy here', [term(1, 'a')], [term(1, 'b', null, 0, 'tag')], 'replace', 1, /belongs to tag\/b/],
    ['it is too deep', chain, [], 'merge', MAX_TERM_DEPTH + 2, /deeper than 6/],
    ['it would be below itself', [term(1, 'a', 2, 1), term(2, 'b', 1, 1)], [], 'merge', 1, /deeper than 6/],
    ['it would be below a term that is below it here', [term(1, 'a', 2, 1)], [term(1, 'a'), term(2, 'b', 1, 1)], 'replace', 1, /deeper than 6/],
    ['a term that stays has its address', [term(1, 'a')], [term(1, 'b'), term(2, 'a')], 'replace', 1, /same address/],
  ])('says so when %s', (_why, wanted, current, mode, n, reason) => {
    const { create, problems } = plan(wanted, current, mode)
    expect(problems.get(id(n))).toMatch(reason)
    if (mode === 'merge') expect(create.map((each) => each.id)).not.toContain(id(n))
  })

  it('does not use a term of an import that is not published yet', () => {
    const current = [{ ...term(1, 'own'), pending: true }, { ...term(2, 'place'), pending: true }, { ...term(3, 'parent'), pending: true }]
    const { create, idFor, problems } = plan([term(1, 'own'), term(12, 'place'), term(13, 'below', 3, 1), term(14, 'fine')], current, 'merge')
    expect(create).toEqual([term(14, 'fine')])
    expect([...idFor.keys()]).toEqual([id(14)])
    for (const n of [1, 12, 13]) expect(problems.get(id(n))).toMatch(/not published yet/)
  })
})

describe.each(await bothDatabases())('termWrites on %s', (name, { db, teardown }) => {
  const editor: Actor = { userId: 'editor', capabilities: ['taxonomy.manage'] }
  beforeAll(() => pushSchema(db))
  afterAll(() => teardown())
  const restore = (taxonomy: string, wanted: readonly TermRef[]) => writeOnce(db, { lock: termsLock(taxonomy) }, async () => {
    // With the pending ones.
    const current = await db.select().from(taxonomyTerms).where(eq(taxonomyTerms.taxonomy, taxonomy))
    const found = plan(wanted, current, 'replace')
    expect(found.problems).toEqual(new Map())
    return {
      result: undefined,
      checks: [termsUnchanged(name === 'D1' ? 'sqlite' : 'postgres', current), sql`(SELECT COUNT(*) FROM taxonomy_terms WHERE taxonomy = ${taxonomy}) = ${current.length}`],
      writes: termWrites(found),
    }
  })

  it('takes the terms back to what the file says', async () => {
    const file = [term(1, 'one'), term(2, 'two'), term(3, 'three', 1, 1), term(4, 'four', 3, 2)]
    await restore('category', file)
    const sorted = (terms: readonly TermRef[]) => [...terms].sort((a, b) => a.id.localeCompare(b.id))
    expect(sorted(await listTerms(db, 'category'))).toEqual(file)

    // One and two swap their slugs, three goes to the top and a new one comes below it.
    await db.execute(sql`UPDATE taxonomy_terms SET slug = 'swap' WHERE id = ${id(1)}`)
    await db.execute(sql`UPDATE taxonomy_terms SET slug = 'one' WHERE id = ${id(2)}`)
    await db.execute(sql`UPDATE taxonomy_terms SET slug = 'two', name = 'Other' WHERE id = ${id(1)}`)
    await db.execute(sql`UPDATE taxonomy_terms SET parent_id = NULL, depth = 0 WHERE id = ${id(3)}`)
    await db.execute(sql`UPDATE taxonomy_terms SET depth = 1 WHERE id = ${id(4)}`)
    const since = await createTerm(db, editor, { taxonomy: 'category', slug: 'since', name: 'Since', parentId: id(4) })
    expect(since.depth).toBe(2)
    const pending = await addPending(db, { taxonomy: 'category', slug: 'pending', parentId: id(3), depth: 1 })
    await restore('category', file)
    expect(sorted((await listTerms(db, 'category')).filter((each) => each.id !== since.id))).toEqual(file)
    expect((await listTerms(db, 'category')).at(-1)).toEqual({ ...since, depth: 3 })
    expect(await db.select({ depth: taxonomyTerms.depth }).from(taxonomyTerms).where(eq(taxonomyTerms.id, pending))).toEqual([{ depth: 2 }])
  })

  it('writes many terms', async () => {
    const root = term(1_000, 'root', null, 0, 'many')
    const file = [root, ...Array.from({ length: 300 }, (_, n) => term(1_001 + n, `term-${n}`, 1_000, 1, 'many'))]
    expect(termWrites(plan(file, [], 'merge')).length).toBeLessThan(50)
    await restore('many', file)
    expect(await listTerms(db, 'many')).toHaveLength(301)
  })
})
