import { eq, sql, type SQL } from 'drizzle-orm'
import { pgTable, text, uuid } from 'drizzle-orm/pg-core'
import { together, writeOnce } from '@openprim/db/one-write'
import type { Actor } from '@openprim/util/actor'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readRows, type TaxonomyDb } from './db.js'
import { addPending, bothDatabases, everything, overlap } from './d1-harness.js'
import type { TermRef } from './model.js'
import { pushSchema } from './push-schema.js'
import { setTerms, termsOf } from './records.js'
import { assignedTerms, assignmentWrites, removeAssignments, termsLock, termsUnchanged } from './sql.js'
import { createTerm, deleteTerm, listTerms, updateTerm } from './terms.js'

const editor: Actor = { userId: 'editor', capabilities: ['taxonomy.manage', 'taxonomy.assign'] }
/** The table of another package. On PostgreSQL its ids are of the type uuid. */
const notes = pgTable('notes', { id: uuid('id').primaryKey(), title: text('title').notNull() })

describe.each(await bothDatabases())('the parts for other packages on %s', (name, { db, teardown }) => {
  const dialect = name === 'D1' ? 'sqlite' : 'postgres'
  beforeAll(async () => {
    await pushSchema(db)
    await db.execute(sql.raw(`CREATE TABLE notes (id ${name === 'D1' ? 'text' : 'uuid'} PRIMARY KEY, title text NOT NULL)`))
  })
  afterAll(() => teardown())
  const make = (taxonomy: string, slug: string) => createTerm(db, editor, { taxonomy, slug, name: slug.toUpperCase() })
  const slugsOf = async (id: string) => (await termsOf(db, 'note', [id])).get(id)!.map(({ slug }) => slug)
  const titles = async () => (await db.select().from(notes)).map(({ title }) => title)

  /** Saves a note with those of its terms that are there. */
  const saveNote = (on: TaxonomyDb, id: string, title: string, taxonomy: string, termIds: readonly string[]) =>
    writeOnce(on, { lock: termsLock(taxonomy) }, async (reader) => {
      const terms = (await listTerms(reader, taxonomy)).filter((term) => termIds.includes(term.id))
      return {
        result: terms,
        checks: [termsUnchanged(dialect, terms)],
        writes: [
          sql`INSERT INTO notes (id, title) VALUES (${id}, ${title}) ON CONFLICT (id) DO UPDATE SET title = excluded.title`,
          ...assignmentWrites(dialect, 'note', [{ id, termIds: terms.map((term) => term.id) }]),
        ],
      }
    })

  it('save a record together with its terms', async () => {
    const [a, b] = [await make('one', 'a'), await make('one', 'b')], id = crypto.randomUUID()
    expect(await saveNote(db, id, 'first', 'one', [a.id, b.id])).toEqual([a, b])
    expect(await slugsOf(id)).toEqual(['a', 'b'])
    await saveNote(db, id, 'second', 'one', [b.id])
    expect(await slugsOf(id)).toEqual(['b'])
    expect(await titles()).toEqual(['second'])

    // A term that is not there stops the whole write.
    const before = await everything(db)
    const wrong = writeOnce(db, {}, async () => ({
      result: undefined, checks: [], writes: [
        sql`UPDATE notes SET title = 'lost' WHERE id = ${id}`, ...assignmentWrites(dialect, 'note', [{ id, termIds: [crypto.randomUUID()] }]),
      ],
    }))
    await expect(wrong).rejects.toThrow()
    expect(await titles()).toEqual(['second'])
    expect(await everything(db)).toEqual(before)
  })

  it('read the terms again when one of them changes before the write', async () => {
    const [gone, renamed] = [await make('meanwhile', 'gone'), await make('meanwhile', 'renamed')], id = crypto.randomUUID()
    expect(await overlap(db, (on) => deleteTerm(on, editor, gone.id), (on) => saveNote(on, id, 'deleted', 'meanwhile', [gone.id, renamed.id]))).toEqual([renamed])
    expect(await slugsOf(id)).toEqual(['renamed'])
    expect(await overlap(db, (on) => updateTerm(on, editor, renamed.id, { name: 'New' }), (on) => saveNote(on, id, 'renamed', 'meanwhile', [renamed.id]))).toEqual([{ ...renamed, name: 'New' }])
  })

  it('save several records as one, or none of them', async () => {
    const term = await make('all', 'a'), [first, second, third] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()] as const
    await together(db, async (all) => {
      await saveNote(all, first, 'together one', 'all', [term.id])
      await saveNote(all, second, 'together two', 'all', [term.id])
      await setTerms(all, editor, { entityType: 'note', entityId: third, termIds: [term.id] })
    })
    expect([await slugsOf(first), await slugsOf(second), await slugsOf(third)]).toEqual([['a'], ['a'], ['a']])

    const before = await everything(db)
    const failing = together(db, async (all) => {
      await saveNote(all, first, 'lost', 'all', [])
      await writeOnce(all, {}, async () => ({ result: undefined, checks: [], writes: [sql`INSERT INTO no_such_table VALUES (1)`] }))
    })
    await expect(failing).rejects.toThrow()
    expect(await everything(db)).toEqual(before)
    expect(await titles()).not.toContain('lost')
  })

  it('replace the terms of many records with few queries', async () => {
    const terms = [await make('bulk', 'a'), await make('bulk', 'b'), await make('bulk', 'c')], old = await make('bulk', 'old')
    const records = Array.from({ length: 4_000 }, () => ({ id: crypto.randomUUID(), termIds: terms.map(({ id }) => id) }))
    await setTerms(db, editor, { entityType: 'bulk', entityId: records[0]!.id, termIds: [old.id] })
    const writes = assignmentWrites(dialect, 'bulk', [{ id: records[0]!.id, termIds: [old.id] }, ...records])
    // More than one value of D1 takes, so there are several, but not one for each record.
    expect(writes.length).toBeGreaterThan(2)
    expect(writes.length).toBeLessThan(10)
    await writeOnce(db, {}, async () => ({ result: undefined, checks: [], writes }))
    const [count] = await db.execute<{ n: unknown }>(sql`SELECT COUNT(*) AS n FROM taxonomy_assignments WHERE entity_type = 'bulk'`)
    expect(Number(count!.n)).toBe(12_000)
    expect((await termsOf(db, 'bulk', [records[0]!.id])).get(records[0]!.id)).toEqual(terms)
    expect(assignmentWrites(dialect, 'bulk', [])).toEqual([])
  })

  it('give the terms of a record in FROM and EXISTS, without those of an open import', async () => {
    const [music, art] = [await make('read', 'music'), await make('read', 'art')], pending = await addPending(db, { taxonomy: 'read', slug: 'pending' })
    const [one, two] = [crypto.randomUUID(), crypto.randomUUID()]
    for (const [id, title] of [[one, 'read one'], [two, 'read two']]) await db.execute(sql`INSERT INTO notes (id, title) VALUES (${id}, ${title})`)
    // Whoever imports gives records the terms before anybody sees them.
    await writeOnce(db, {}, async () => ({ result: undefined, checks: [], writes: assignmentWrites(dialect, 'note', [{ id: one, termIds: [music.id, pending] }, { id: two, termIds: [art.id] }]) }))
    await setTerms(db, editor, { entityType: 'other', entityId: two, termIds: [music.id] })

    const row = { record_id: one, id: music.id, taxonomy: 'read', slug: 'music', name: 'MUSIC', parent_id: null, depth: 0 }
    expect(await db.execute(sql`SELECT * FROM ${assignedTerms('note')} AS term WHERE term.record_id = ${one}`)).toEqual([row])
    const having = (condition: SQL) => db.execute(sql`SELECT title FROM notes WHERE EXISTS (
      SELECT 1 FROM ${assignedTerms('note')} AS term WHERE term.record_id = CAST(notes.id AS text) AND ${condition})`)
    expect(await having(sql`term.taxonomy = 'read' AND term.slug = ${'music'}`)).toEqual([{ title: 'read one' }])
    expect(await having(sql`term.id = ${pending}`)).toEqual([])
  })

  it('take the terms away from the records of a list or a query', async () => {
    const [a, b] = [await make('away-a', 'a'), await make('away-b', 'b')], ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()] as const
    for (const id of ids) await saveNote(db, id, `away ${id}`, 'away-a', [])
    const fill = async () => { for (const id of ids) await setTerms(db, editor, { entityType: 'note', entityId: id, termIds: [a.id, b.id] }) }
    const left = async () => Promise.all(ids.map(slugsOf))
    const both = ['a', 'b']
    await setTerms(db, editor, { entityType: 'other', entityId: ids[0], termIds: [a.id] })

    await fill()
    await db.execute(removeAssignments('note', [ids[0], ids[1]], { taxonomy: 'away-a' }))
    expect(await left()).toEqual([['b'], ['b'], both])
    await fill()
    await db.execute(removeAssignments('note', sql`SELECT id FROM notes WHERE title IN (${`away ${ids[0]}`}, ${`away ${ids[2]}`})`))
    expect(await left()).toEqual([[], both, []])
    await fill()
    await db.execute(removeAssignments('note', db.select({ id: notes.id }).from(notes).where(eq(notes.title, `away ${ids[1]}`)), { taxonomy: 'away-b' }))
    expect(await left()).toEqual([both, ['a'], both])
    await db.execute(removeAssignments('note', []))
    expect(await left()).toEqual([both, ['a'], both])
    await db.execute(removeAssignments('note', ids))
    expect(await left()).toEqual([[], [], []])
    expect((await termsOf(db, 'other', [ids[0]])).get(ids[0])).toEqual([a])
  })

  it('notice every change of a term', async () => {
    const parent = await make('same', 'parent')
    const child = await createTerm(db, editor, { taxonomy: 'same', slug: 'child', name: `It's "one"`, parentId: parent.id })
    const holds = async (terms: Parameters<typeof termsUnchanged>[1]) => {
      const [row] = await readRows<{ ok: unknown }>(db, sql`SELECT CASE WHEN ${termsUnchanged(dialect, terms)} THEN 1 ELSE 0 END AS ok`)
      return Number(row!.ok) === 1
    }
    expect(await holds([])).toBe(true)
    expect(await holds([parent, child, child])).toBe(true)
    const others: TermRef[] = [
      { ...child, id: crypto.randomUUID() }, { ...child, taxonomy: 'x' }, { ...child, slug: 'x' }, { ...child, name: 'x' }, { ...child, parentId: null },
      { ...child, parentId: child.id }, { ...child, depth: 2 }, { ...parent, parentId: child.id },
    ]
    for (const other of others) expect(await holds([parent, other])).toBe(false)
    const pending = await addPending(db, { taxonomy: 'same', slug: 'pending' })
    const read = { id: pending, taxonomy: 'same', slug: 'pending', name: 'pending', parentId: null, depth: 0 }
    expect(await holds([read])).toBe(false)
    expect(await holds([parent, { ...read, pending: true }])).toBe(true)
    expect(await holds([{ ...parent, pending: true }])).toBe(false)
    await deleteTerm(db, editor, child.id)
    expect(await holds([parent, child])).toBe(false)
    expect(await holds([parent])).toBe(true)
  })
})
