import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { sql } from 'drizzle-orm'
import { defineFieldBlock, getValues, listFieldsRevisions, pushSchema as pushFields, recordFields, recordOptions, registerFieldGroups, type BlockDocument, type FieldGroup, type FieldsDb } from '@openprim/fields'
import { recordFieldsTransfer, type FieldsExportManifest } from '@openprim/fields/migrate'
import type { Actor } from '@openprim/util/actor'
import { bothDatabases } from './d1-harness.js'
import { createEntry, getEntry, listEntries, listRevisions } from './entries.js'
import { exportContent, importContent, type ContentArchive } from './migrate.js'
import { registerContentTypes } from './register.js'
import { defineContentType } from './registry.js'
import { pushSchema } from './tables.js'
import { continueImport, getImport, previewImport, publishImport, startImport, undoImport, type StartImportOptions } from './transfer.js'
import { loadEntry, restoreEntryVersion, saveEntry } from './with-fields.js'

const about: FieldGroup = {
  key: 'about', title: 'About', active: true, location: [[{ parameter: 'entityType', operator: 'eq', value: 'content' }]],
  fields: [{ key: 'lead', name: 'lead', label: 'Lead', type: 'text', settings: {} }, { key: 'text', name: 'text', label: 'Text', type: 'richText', settings: {} }],
}
const teaser: FieldGroup = {
  key: 'teaser', title: 'Teaser', active: true, location: [[{ parameter: 'surface', operator: 'eq', value: 'block' }]],
  fields: [{ key: 'heading', name: 'heading', label: 'Heading', type: 'text', settings: {} }],
}
const hero = defineFieldBlock({ key: 'hero', title: 'Hero', fieldGroupKeys: ['teaser'] })
const blocks: BlockDocument = { version: 1, roots: [{ kind: 'inline', id: 'top', type: 'hero', blockDefinitionRevision: 1, fieldGroups: [{ groupKey: 'teaser', definitionRevision: 1, values: { heading: 'Hello' } }] }] }

const types = [defineContentType({ key: 'article', name: 'Article', public: true }), defineContentType({ key: 'note', name: 'Note', public: true })]
/** Its rights have names of their own. */
const news = defineContentType({ key: 'news', name: 'News', public: true, capabilities: { create: 'editorial.create' } })
const admin: Actor = { userId: 'admin', capabilities: [...types.flatMap(({ capabilities }) => Object.values(capabilities)), 'content.export', 'content.import', 'fields.edit'] }
const sanitize = (html: string) => html
const editing = { sanitize, fields: recordFields({ sanitize, codeBlocks: [hero] }) }
const authorization = { assert: () => undefined, assertDefinitionMigration: () => ({ policyVersion: 'v1' }) }
const fields = recordFieldsTransfer({ sanitize, authorization, codeBlocks: [hero] })
type SiteFile = ContentArchive<FieldsExportManifest>
const options: StartImportOptions = { sanitize, fields }
const targets = await bothDatabases()

describe.each((await bothDatabases()).map(([name, from], index) => [name, from, targets[index]![1]] as const))('moving content on %s', (name, from, to) => {
  let id = ''
  const there = to.db as unknown as FieldsDb
  beforeAll(async () => {
    for (const { db } of [from, to]) {
      await pushSchema(db)
      await pushFields(db as unknown as FieldsDb)
    }
    await registerContentTypes(from.db, types)
    await registerFieldGroups(from.db as unknown as FieldsDb, [about, teaser])
    const first = await saveEntry(from.db, admin, null, { type: 'article', slug: 'first', title: 'One', body: '<p>Text</p>', fields: { about: { lead: 'Before', text: '<p>Rich</p>' } }, blocks }, editing)
    id = first.entry.id
    await saveEntry(from.db, admin, id, { title: 'Two', fields: { about: { lead: 'After' } } }, { ...editing, version: first.version })
  })
  afterAll(async () => { for (const { stop } of [from, to]) await stop() })

  const read = async (): Promise<SiteFile> => JSON.parse(JSON.stringify(await exportContent(from.db, admin, { types: ['article'], revisions: true, fields })))
  const stage = async (file: ContentArchive, more: StartImportOptions = {}) => {
    let job = await startImport(to.db, admin, file, { ...options, ...more })
    while (job.state === 'applying') job = await continueImport(to.db, admin, job.id, file, options)
    return job
  }
  const seen = async () => ({ entry: await getEntry(to.db, admin, { id }), fields: (await getValues(there, { type: 'content', id })).values })

  /** The file with one of its entries. */
  const partOf = ({ fields: own, ...file }: SiteFile, ref: string): SiteFile => {
    const only = <Item extends { sourceRef: { entityId: string } }>(items: readonly Item[] | undefined) => (items ?? []).filter(({ sourceRef }) => sourceRef.entityId === ref)
    return {
      ...file, terms: [], revisions: [], entries: file.entries.filter((entry) => entry.id === ref),
      fields: { ...own!, entities: only(own!.entities), revisions: only(own!.revisions), blockDocuments: only(own!.blockDocuments) },
    }
  }

  it('brings entries with their fields, blocks and versions, shows all of it at once, and takes it back', async () => {
    const file = await read()
    expect(await previewImport(to.db, admin, file, options)).toMatchObject({ conflicts: [], counts: { types: 1, entries: 1, revisions: 1 }, fields: { conflicts: [], counts: { entities: 1, blockDocuments: 1 } } })
    const own = crypto.randomUUID(), job = await stage(file, { id: own })
    expect(job).toEqual({ id: own, state: 'staged' })
    expect(await startImport(to.db, admin, file, { ...options, id: own })).toEqual(job)
    expect(await seen()).toEqual({ entry: null, fields: {} })

    const failing = { ...options, onChange: () => [sql`INSERT INTO no_such_table VALUES (1)`] }
    await expect(publishImport(to.db, admin, own, failing)).rejects.toThrow()
    expect(await getImport(to.db, admin, own, options)).toEqual(job)
    expect(await seen()).toEqual({ entry: null, fields: {} })

    for (let time = 1; time <= 2; time++) expect(await publishImport(to.db, admin, own, options)).toEqual({ id: own, state: 'published' })
    const moved = (await loadEntry(to.db, admin, id, editing))!
    expect(moved).toMatchObject({ entry: { title: 'Two', body: '<p>Text</p>' }, fields: { about: { lead: 'After', text: '<p>Rich</p>' } }, blocks })
    expect((await listRevisions(to.db, admin, id)).items).toMatchObject([{ title: 'One' }])

    for (let time = 1; time <= 2; time++) expect(await undoImport(to.db, admin, own, options)).toEqual({ id: own, state: 'undone' })
    expect(await seen()).toEqual({ entry: null, fields: {} })
  }, 90_000)

  it('replaces what is here only when it is asked to, and can go back to an older version of all of it', async () => {
    await publishImport(to.db, admin, (await stage(await read())).id, options)
    const { version } = (await loadEntry(from.db, admin, id, editing))!
    await saveEntry(from.db, admin, id, { title: 'Three', fields: { about: { lead: 'Again' } } }, { ...editing, version })
    const file = await read()
    expect((await previewImport(to.db, admin, file, options)).conflicts.length).toBeGreaterThan(0)
    await expect(startImport(to.db, admin, file, options)).rejects.toMatchObject({ code: 'conflict', publicError: { status: 409 } })
    const job = await stage(file, { onConflict: 'replace' })
    expect(await seen()).toMatchObject({ entry: { title: 'Two' }, fields: { about: { lead: 'After' } } })
    await publishImport(to.db, admin, job.id, options)
    expect(await seen()).toMatchObject({ entry: { title: 'Three' }, fields: { about: { lead: 'Again' } } })

    const now = (await loadEntry(to.db, admin, id, editing))!, first = (await listRevisions(to.db, admin, id)).items.find(({ title }) => title === 'One')!
    expect(await restoreEntryVersion(to.db, admin, id, first.id, { ...editing, version: now.version })).toMatchObject({ entry: { title: 'One' }, fields: { about: { lead: 'Before' } } })
    // Somebody changed the entry since, and an undo would take that away.
    await expect(undoImport(to.db, admin, job.id, options)).rejects.toMatchObject({ code: 'stale-plan', publicError: { status: 409 } })
    expect(await seen()).toMatchObject({ entry: { title: 'One' } })
  }, 90_000)

  it('does not forget the fields, and does not mix up files', async () => {
    const file = await read(), { id: job } = await startImport(to.db, admin, file, { ...options, onConflict: 'replace' })
    for (const step of [() => continueImport(to.db, admin, job, file, { sanitize }), () => publishImport(to.db, admin, job, { sanitize }), () => undoImport(to.db, admin, job, { sanitize })]) {
      await expect(step()).rejects.toMatchObject({ code: 'validation', field: 'fields' })
    }
    await expect(startImport(to.db, admin, file, { sanitize })).rejects.toMatchObject({ code: 'validation', field: 'fields' })
    await expect(importContent(to.db, admin, file, { mode: 'merge', sanitize })).rejects.toMatchObject({ name: 'ContentMigrateError', detail: expect.stringContaining('startImport') })
    const other = { ...file, entries: file.entries.map((entry) => ({ ...entry, title: 'Other' })) }
    await expect(continueImport(to.db, admin, job, other, options)).rejects.toMatchObject({ code: 'conflict', field: 'file' })
    await expect(startImport(to.db, admin, other, { ...options, id: job, onConflict: 'replace' })).rejects.toMatchObject({ code: 'conflict', field: 'id' })
    await expect(publishImport(to.db, admin, job, options)).rejects.toMatchObject({ code: 'stale-journal' })
    expect(await undoImport(to.db, admin, job, options)).toEqual({ id: job, state: 'undone' })
  }, 90_000)

  it('asks for the rights that the file takes, before it tells anything', async () => {
    const file = await read(), { id: job } = await startImport(to.db, admin, file, { ...options, onConflict: 'replace' })
    const helper: Actor = { userId: 'helper', capabilities: ['content.import'] }, stranger: Actor = { userId: 'stranger', capabilities: [] }
    const denied = { publicError: { code: 'CONTENT_FORBIDDEN', status: 403 } }
    await expect(previewImport(to.db, stranger, file, options)).rejects.toMatchObject(denied)
    await expect(startImport(to.db, helper, file, { ...options, onConflict: 'replace' })).rejects.toMatchObject(denied)
    await expect(startImport(to.db, helper, file, { ...options, onConflict: 'replace' })).rejects.toMatchObject({ detail: expect.stringMatching(/not allowed without article\./) })
    await expect(previewImport(to.db, stranger, file, options)).rejects.toMatchObject({ detail: 'not allowed without content.import' })
    for (const person of [stranger, helper]) {
      await expect(getImport(to.db, person, job, options)).rejects.toMatchObject(denied)
      await expect(undoImport(to.db, person, job, options)).rejects.toMatchObject(denied)
    }
    expect(await getImport(to.db, admin, crypto.randomUUID(), options)).toBeNull()
    await undoImport(to.db, admin, job, options)
  }, 90_000)

  it('adds what is new to a site that has the same types and groups, and keeps what is there', async () => {
    const second = await saveEntry(from.db, admin, null, { type: 'article', slug: 'second', title: 'Second', body: '', fields: { about: { lead: 'New' } }, blocks }, editing)
    const history = async () => [(await listRevisions(to.db, admin, id)).items, (await listFieldsRevisions(there, admin, { ref: { type: 'content', id }, limit: 50 }, recordOptions())).items]
    const before = await loadEntry(to.db, admin, id, editing), versions = await history(), job = await stage(await read(), { onConflict: 'keep' })
    await publishImport(to.db, admin, job.id, options)
    expect(await loadEntry(to.db, admin, id, editing)).toEqual(before)
    expect(await history()).toEqual(versions)
    expect(await loadEntry(to.db, admin, second.entry.id, editing)).toMatchObject({ entry: { title: 'Second' }, fields: { about: { lead: 'New' } }, blocks })
  }, 90_000)

  it('takes new entries to a site with the same types and groups without a conflict, and adds no fields to an entry that is kept', async () => {
    const third = await saveEntry(from.db, admin, null, { type: 'article', slug: 'third', title: 'Third', body: '' }, editing), ref = third.entry.id
    const whole = await read(), part = (file: SiteFile) => partOf(file, ref)
    expect(await previewImport(to.db, admin, part(whole), options)).toMatchObject({ conflicts: [], fields: { conflicts: [] } })
    await publishImport(to.db, admin, (await stage(part(whole))).id, options)
    const moved = await loadEntry(to.db, admin, ref, editing)
    expect(moved).toMatchObject({ entry: { title: 'Third' }, fields: {} })

    await saveEntry(from.db, admin, ref, { fields: { about: { lead: 'Later' } }, blocks }, { ...editing, version: third.version })
    const later = part(await read())
    expect(later.fields!.entities).toHaveLength(1)
    await publishImport(to.db, admin, (await stage(later, { onConflict: 'keep' })).id, options)
    expect(await loadEntry(to.db, admin, ref, editing)).toEqual(moved)

    for (const other of [{ entityId: id }, { entityType: 'product' }]) {
      const foreign = { ...later, fields: { ...later.fields!, entities: later.fields!.entities!.map((entity) => ({ ...entity, sourceRef: { ...entity.sourceRef, ...other } })) } }
      await expect(startImport(to.db, admin, foreign, { ...options, onConflict: 'replace' })).rejects.toMatchObject({ code: 'validation', field: 'fields' })
    }
  }, 90_000)

  it('gives an entry that it replaces the fields and blocks of the file, also when there are none', async () => {
    const { entry: { id: ref } } = await saveEntry(from.db, admin, null, { type: 'article', slug: 'bare', title: 'Bare', body: '' }, editing), file = await read()
    await publishImport(to.db, admin, (await stage(partOf(file, ref))).id, options)
    const { version } = (await loadEntry(to.db, admin, ref, editing))!
    await saveEntry(to.db, admin, ref, { fields: { about: { lead: 'Mine' } }, blocks }, { ...editing, version })
    const withFields = async () => { const { fields: values, blocks: { roots } } = (await loadEntry(to.db, admin, ref, editing))!; return { values, roots } }
    const mine = await withFields(), job = await stage(file, { onConflict: 'replace' })
    expect(mine.roots).toHaveLength(1)
    await publishImport(to.db, admin, job.id, options)
    expect(await withFields()).toEqual({ values: {}, roots: [] })
    await undoImport(to.db, admin, job.id, options)
    expect(await withFields()).toEqual(mine)
  }, 90_000)

  it('asks for the rights by the names that a type gives them', async () => {
    const byDefault: Actor = { userId: 'other', capabilities: [...Object.keys(news.capabilities).map((right) => `news.${right}`), 'content.export', 'content.import'] }
    const editor: Actor = { ...byDefault, capabilities: [...byDefault.capabilities, 'editorial.create'] }
    for (const { db } of [from, to]) await registerContentTypes(db, [news])
    await createEntry(from.db, editor, { type: 'news', slug: 'news', title: 'News', body: '' }, { sanitize })
    const file = JSON.parse(JSON.stringify(await exportContent(from.db, editor, { types: ['news'] }))) as ContentArchive
    await expect(startImport(to.db, byDefault, file, { sanitize })).rejects.toMatchObject({ code: 'authorization', detail: 'not allowed without editorial.create', publicError: { status: 403 } })
    const { id: job } = await startImport(to.db, editor, file, { sanitize })
    await expect(undoImport(to.db, byDefault, job, { sanitize })).rejects.toMatchObject({ code: 'authorization' })
    expect(await undoImport(to.db, editor, job, { sanitize })).toEqual({ id: job, state: 'undone' })
  }, 90_000)

  it('moves a site of many entries, and says at once when one of them is too long for D1', async () => {
    await createEntry(from.db, admin, { type: 'note', slug: 'note', title: 'Note', body: '' }, { sanitize })
    const file = JSON.parse(JSON.stringify(await exportContent(from.db, admin, { types: ['note'] }))) as ContentArchive
    const many = (count: number): ContentArchive => ({ ...file, entries: Array.from({ length: count }, (_, index) => ({ ...file.entries[0]!, id: crypto.randomUUID(), slug: `note-${index}` })) })
    const total = async () => (await listEntries(to.db, admin, { types: ['note'], withTotal: true })).total
    // More than one step, and more than D1 takes as single values of a statement.
    const site = many(120), keep = { sanitize, onConflict: 'keep' } as const
    let job = await startImport(to.db, admin, site, keep)
    while (job.state === 'applying') job = await continueImport(to.db, admin, job.id, site, { sanitize })
    await publishImport(to.db, admin, job.id, { sanitize })
    expect(await total()).toBe(120)
    await undoImport(to.db, admin, job.id, { sanitize })
    // The type came with the import, so it is gone, too.
    await expect(total()).rejects.toThrow('unknown content type note')
    expect(await to.db.execute(sql`SELECT id FROM content_entries WHERE type = 'note'`)).toHaveLength(0)

    const large = { ...file, entries: [{ ...file.entries[0]!, body: 'x'.repeat(1_960_000) }] }, { tooBig, conflicts } = await previewImport(to.db, admin, large, keep)
    expect(conflicts).toEqual([])
    if (name === 'PostgreSQL') {
      expect(tooBig).toBeUndefined()
      return
    }
    expect(tooBig).toMatch(/takes 1\.97 MB of 1\.95 MB in one row/)
    await expect(startImport(to.db, admin, large, keep)).rejects.toMatchObject({ code: 'limit', detail: tooBig, publicError: { status: 413 } })
  }, 120_000)

  // Counted before anything of the fields is read, so one database is enough.
  it.runIf(name === 'PostgreSQL')('says what to do when more entries with fields than one file takes are exported', async () => {
    await from.db.execute(sql`INSERT INTO content_entries (id, slug, type, title, body, status, visibility, author, created_at, updated_at, last_edited_by)
      SELECT gen_random_uuid(), 'many-' || n, 'note', 'Many', '', 'draft', 'public', 'admin', now(), now(), 'admin' FROM generate_series(1, 10001) AS n`)
    await expect(exportContent(from.db, admin, { types: ['note'], fields })).rejects.toMatchObject({ code: 'too-large', detail: expect.stringMatching(/at most 10,000 entries.*`types`.*`exportFields`/), publicError: { status: 413 } })
  }, 90_000)
})
