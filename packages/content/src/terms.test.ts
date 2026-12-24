import { countTerms, createTerm, deleteTerm, listTerms, setTerms, termsOf, updateTerm, type TaxonomyDb, type TermRef } from '@openprim/taxonomy'
import { system, type Actor } from '@openprim/util/actor'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bothDatabases } from './d1-harness.js'
import { createAutosave, createEntry, getEntry, listRevisions, remove, restoreRevision, updateEntry } from './entries.js'
import { continueImport, exportContent, importContent, previewImport, publishImport, startImport, undoImport, type ContentArchive } from './migrate.js'
import { registerContentTypes } from './register.js'
import { defineContentType } from './registry.js'
import { pushSchema } from './tables.js'

const post = defineContentType({ key: 'post', name: 'Post', public: true, taxonomies: ['topic'] })
const writer: Actor = { userId: 'writer', capabilities: ['post.create', 'post.read', 'post.editOwn', 'post.manageTerms', 'post.deleteOwn'] }
const options = { sanitize: (html: string) => html }
let count = 0

describe.each(await bothDatabases())('the terms of entries on %s', (_name, { db, other, stop }) => {
  const terms = db as unknown as TaxonomyDb
  beforeAll(async () => {
    await pushSchema(db)
    await registerContentTypes(db, [post])
  })
  afterAll(() => stop())
  const make = (name: string, taxonomy = 'topic', parentId: string | null = null) => createTerm(terms, system, { taxonomy, slug: `${name.toLowerCase()}-${++count}`, name, parentId })
  const write = (...chosen: TermRef[]) => createEntry(db, writer, { type: 'post', slug: `entry-${++count}`, title: 'One', body: '', termIds: chosen.map(({ id }) => id) }, options)
  /** How many entries have the term, also those that nobody can see. */
  const users = async (term: TermRef, entityType = 'content') => (await countTerms(terms, { taxonomy: term.taxonomy, entityType })).get(term.id)
  const pending = async (slug: string) => {
    const id = crypto.randomUUID()
    await db.execute(sql`INSERT INTO taxonomy_terms (id, taxonomy, slug, name, import_id, pending, created_at) VALUES (${id}, 'topic', ${slug}, 'Soon', 'other-import', true, '2026-03-01T10:00:00.000Z')`)
    return id
  }

  it('are chosen by whoever may write the entry and has the right for its terms', async () => {
    const [a, b] = [await make('A'), await make('B')], entry = await write(a)
    expect(entry.terms).toEqual([a])
    expect((await updateEntry(db, writer, entry.id, { termIds: [b.id, a.id] }, options)).terms).toEqual([a, b])
    expect((await updateEntry(db, writer, entry.id, { title: 'Two' }, options)).terms).toEqual([a, b])
    await expect(updateEntry(db, { userId: 'stranger', capabilities: ['post.read', 'taxonomy.assign'] }, entry.id, { termIds: [] }, options)).rejects.toMatchObject({ code: 'access-denied' })

    const elsewhere = await make('Elsewhere', 'room')
    for (const termId of [elsewhere.id, crypto.randomUUID(), 'x', await pending(`soon-${++count}`)]) {
      await expect(updateEntry(db, writer, entry.id, { title: 'Three', termIds: [a.id, termId] }, options)).rejects.toMatchObject({ code: 'validation', field: 'termIds' })
    }
    expect(await getEntry(db, writer, { id: entry.id })).toMatchObject({ title: 'Two', terms: [a, b] })
    expect((await updateEntry(db, writer, entry.id, { termIds: [] }, options)).terms).toEqual([])
  })

  it('stay as they are for an editor who may only write the text', async () => {
    const [a, b] = [await make('A'), await make('B')], entry = await write(a), denied = { code: 'access-denied' }
    const editor: Actor = { userId: 'editor', capabilities: ['post.create', 'post.read', 'post.editOwn', 'post.editOthers', 'taxonomy.assign'] }
    expect(await updateEntry(db, editor, entry.id, { title: 'Two', body: 'New' }, options)).toMatchObject({ title: 'Two', body: 'New', terms: [a] })
    for (const termIds of [[b.id], [a.id, b.id], []]) await expect(updateEntry(db, editor, entry.id, { title: 'Three', termIds }, options)).rejects.toMatchObject(denied)
    await expect(createAutosave(db, editor, entry.id, { termIds: [b.id] }, options)).rejects.toMatchObject(denied)
    await expect(createEntry(db, editor, { type: 'post', slug: `entry-${++count}`, title: 'One', body: '', termIds: [b.id] }, options)).rejects.toMatchObject(denied)
    expect(await getEntry(db, writer, { id: entry.id })).toMatchObject({ title: 'Two', terms: [a] })
    expect(await users(b)).toBe(0)
  })

  it('follow what happens to the term', async () => {
    const term = await make('Old name'), entry = await write(term)
    const renamed = await updateTerm(terms, system, term.id, { name: 'New name' })
    expect((await getEntry(db, writer, { id: entry.id }))?.terms).toEqual([renamed])
    await deleteTerm(terms, system, term.id)
    expect((await getEntry(db, writer, { id: entry.id }))?.terms).toEqual([])
  })

  it('do not have a term that is deleted at the same moment', async () => {
    const term = await make('Short'), entry = await write()
    const [saved] = await Promise.allSettled([updateEntry(db, writer, entry.id, { termIds: [term.id] }, options), deleteTerm(other as unknown as TaxonomyDb, system, term.id)])
    if (saved.status === 'rejected') expect(saved.reason).toMatchObject({ code: 'validation', field: 'termIds' })
    expect((await getEntry(db, writer, { id: entry.id }))?.terms).toEqual([])
  })

  it('come back with a version, without those that were deleted since', async () => {
    const [kept, gone] = [await make('Kept'), await make('Gone')], entry = await write(kept, gone)
    await updateEntry(db, writer, entry.id, { title: 'Two', termIds: [] }, options)
    const [version] = (await listRevisions(db, writer, entry.id)).items
    await deleteTerm(terms, system, gone.id)
    expect(await restoreRevision(db, writer, entry.id, version!.id, options)).toMatchObject({ title: 'One', terms: [kept] })

    await deleteTerm(terms, system, kept.id)
    expect(await restoreRevision(db, writer, entry.id, version!.id, options)).toMatchObject({ title: 'One', terms: [] })
  })

  it('are kept in an autosave, which refuses one that is not there', async () => {
    const term = await make('Draft'), entry = await write()
    expect((await createAutosave(db, writer, entry.id, { termIds: [term.id] }, options)).snapshot).toMatchObject({ termIds: [term.id] })
    await expect(createAutosave(db, writer, entry.id, { termIds: [crypto.randomUUID()] }, options)).rejects.toMatchObject({ code: 'validation', field: 'termIds' })
    expect((await getEntry(db, writer, { id: entry.id }))?.terms).toEqual([])
  })

  it('go with an entry that is deleted for good, and other records keep theirs', async () => {
    const term = await make('Shared'), [entry, neighbour] = [await write(term), await write(term)]
    await setTerms(terms, system, { entityType: 'product', entityId: entry.id, termIds: [term.id] })
    await remove(db, writer, entry.id)
    expect([await users(term), await users(term, 'product')]).toEqual([1, 1])
    expect((await getEntry(db, writer, { id: neighbour.id }))?.terms).toEqual([term])
  })

  it('come with an import and go when it is undone, for somebody with the right to manage terms', async () => {
    const parent = await make('Parent'), term = await make('Child', 'topic', parent.id), { id } = await write(term)
    const whole = JSON.parse(JSON.stringify(await exportContent(db, system, { types: ['post'] }))) as ContentArchive
    const file: ContentArchive = { ...whole, entries: whole.entries.filter((entry) => entry.id === id).map((entry) => ({ ...entry, id: crypto.randomUUID(), slug: 'moved' })) }
    const importing = { ...options, onConflict: 'keep' } as const, helper: Actor = { userId: 'writer', capabilities: [...Object.values(post.capabilities), 'content.import'] }
    await expect(startImport(db, helper, file, importing)).rejects.toMatchObject({ code: 'authorization', detail: 'not allowed without taxonomy.manage' })

    const mover: Actor = { ...helper, capabilities: [...helper.capabilities, 'taxonomy.manage'] }
    let job = await startImport(db, mover, file, importing)
    while (job.state === 'applying') job = await continueImport(db, mover, job.id, file, options)
    expect(await users(term)).toBe(1)
    await publishImport(db, mover, job.id, options)
    expect((await getEntry(db, mover, { type: 'post', slug: 'moved' }))?.terms).toEqual([term])
    expect(await users(term)).toBe(2)
    expect(await undoImport(db, mover, job.id, options)).toEqual({ id: job.id, state: 'undone' })
    expect([await users(term), (await getEntry(db, mover, { id }))?.terms]).toEqual([1, [term]])
  }, 90_000)

  it('stay when an import is undone and another record has them by now, with those above them', async () => {
    const { id } = await write(), whole = JSON.parse(JSON.stringify(await exportContent(db, system, { types: ['post'] }))) as ContentArchive
    const term = (name: string, parent?: TermRef): TermRef => ({ id: crypto.randomUUID(), taxonomy: 'topic', slug: `${name.toLowerCase()}-${++count}`, name, parentId: parent?.id ?? null, depth: parent ? 1 : 0 })
    const above = term('Above'), given = term('Given', above), late = term('Late'), unused = term('Unused'), brought = [above, given, late, unused]
    const entry = { ...whole.entries.find((one) => one.id === id)!, id: crypto.randomUUID(), slug: `undone-${++count}`, terms: [given, late, unused] }
    const file: ContentArchive = { ...whole, entries: [entry], terms: brought }
    const here = async () => new Set((await listTerms(terms, 'topic')).map((one) => one.id)), product = async (key: string) => (await termsOf(terms, 'product', [key])).get(key)

    let job = await startImport(db, system, file, options)
    while (job.state === 'applying') job = await continueImport(db, system, job.id, file, options)
    await publishImport(db, system, job.id, options)
    expect((await getEntry(db, system, { type: 'post', slug: entry.slug }))?.terms).toHaveLength(3)
    await setTerms(terms, system, { entityType: 'product', entityId: 'given', termIds: [given.id] })

    // Somebody chooses one of them at the same moment. Either they get it and it stays, or they hear that it is gone.
    const [undone, chosen] = await Promise.allSettled([
      undoImport(db, system, job.id, options), setTerms(other as unknown as TaxonomyDb, system, { entityType: 'product', entityId: 'late', termIds: [late.id] }),
    ])
    expect(undone).toEqual({ status: 'fulfilled', value: { id: job.id, state: 'undone' } })
    expect(await getEntry(db, system, { type: 'post', slug: entry.slug })).toBeNull()
    expect(await product('given')).toEqual([given])
    expect(await product('late')).toEqual(chosen.status === 'fulfilled' ? [late] : [])
    const left = await here()
    expect(brought.map((one) => left.has(one.id))).toEqual([true, true, chosen.status === 'fulfilled', false])
  }, 90_000)

  it('of an import that is not published yet are not used by another one', async () => {
    const term = await make('Here'), soon = `soon-${++count}`
    await write(term)
    await pending(soon)
    const whole = JSON.parse(JSON.stringify(await exportContent(db, system, { types: ['post'] }))) as ContentArchive
    expect(whole.terms!.map(({ slug }) => slug)).not.toContain(soon)
    const file: ContentArchive = { ...whole, terms: [...whole.terms!, { ...term, id: crypto.randomUUID(), slug: soon }] }
    expect((await previewImport(db, system, file, { ...options, onConflict: 'keep' })).conflicts).toEqual([expect.objectContaining({ message: expect.stringContaining('not published yet') })])
  })

  it('are in a file with all content, also when no entry has them, and those of other records are not', async () => {
    const [unused, room] = [await make('Unused'), await make('Room', 'room')]
    await setTerms(terms, system, { entityType: 'product', entityId: 'product-1', termIds: [room.id] })
    const ids = (await exportContent(db, system)).terms!.map(({ id }) => id)
    expect(ids).toContain(unused.id)
    expect(ids).not.toContain(room.id)
  })

  it('are read from a file that version 0.5.1 wrote', async () => {
    const [entryId, above, below] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()], date = '2026-03-01T10:00:00.000Z'
    const written = {
      version: 1, exportedAt: date,
      entries: [{
        id: entryId, slug: 'written-by-0-5-1', type: 'post', title: 'Old file', body: '', status: 'published', visibility: 'public', publishedAt: date, author: 'writer',
        terms: [{ id: below, taxonomy: 'topic', slug: 'file-jazz', name: 'Jazz', parentId: above, depth: 1 }], createdAt: date, updatedAt: date, parentId: null, menuOrder: 0,
        templateKey: null, excerpt: '', featuredMedia: null, commentStatus: 'open', pingStatus: 'open', sticky: false, format: null, deletedAt: null, lastEditedBy: 'writer', passwordProtected: false,
      }],
      terms: [{ id: above, taxonomy: 'topic', slug: 'file-music', name: 'Music', parentId: null, depth: 0 }, { id: below, taxonomy: 'topic', slug: 'file-jazz', name: 'Jazz', parentId: above, depth: 1 }],
    } as unknown as ContentArchive
    expect(await importContent(db, system, written, { mode: 'merge', ...options })).toMatchObject({ imported: 1, conflicts: [] })
    expect((await getEntry(db, null, { type: 'post', slug: 'written-by-0-5-1' }))?.terms).toEqual([{ id: below, taxonomy: 'topic', slug: 'file-jazz', name: 'Jazz', parentId: above, depth: 1 }])
  })
})
