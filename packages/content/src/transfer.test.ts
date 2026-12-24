import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { sql } from 'drizzle-orm'
import { defineFieldBlock, getValues, pushSchema as pushFields, registerFieldGroups, type BlockDocument, type FieldGroup, type FieldsDb } from '@openprim/fields'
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
const admin: Actor = { userId: 'admin', capabilities: [...types.flatMap(({ capabilities }) => Object.values(capabilities)), 'content.export', 'content.import', 'fields.edit'] }
const sanitize = (html: string) => html
const editing = { sanitize, codeBlocks: [hero] }
const fields = { authorization: { assert: () => undefined, assertDefinitionMigration: () => ({ policyVersion: 'v1' }) }, codeBlocks: [hero] }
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

  const read = async (): Promise<ContentArchive> => JSON.parse(JSON.stringify(await exportContent(from.db, admin, { types: ['article'], revisions: true, fields })))
  const stage = async (file: ContentArchive, more: StartImportOptions = {}) => {
    let job = await startImport(to.db, admin, file, { ...options, ...more })
    while (job.state === 'applying') job = await continueImport(to.db, admin, job.id, file, options)
    return job
  }
  const seen = async () => ({ entry: await getEntry(to.db, admin, { id }), fields: (await getValues(there, { type: 'content', id })).values })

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
    const moved = (await loadEntry(to.db, admin, id, { codeBlocks: [hero] }))!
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
    for (const person of [stranger, helper]) {
      await expect(getImport(to.db, person, job, options)).rejects.toMatchObject(denied)
      await expect(undoImport(to.db, person, job, options)).rejects.toMatchObject(denied)
    }
    expect(await getImport(to.db, admin, crypto.randomUUID(), options)).toBeNull()
    await undoImport(to.db, admin, job, options)
  }, 90_000)

  it('adds what is new to a site that has the same types and groups, and keeps what is there', async () => {
    const second = await saveEntry(from.db, admin, null, { type: 'article', slug: 'second', title: 'Second', body: '', fields: { about: { lead: 'New' } }, blocks }, editing)
    const before = await loadEntry(to.db, admin, id, editing), job = await stage(await read(), { onConflict: 'keep' })
    await publishImport(to.db, admin, job.id, options)
    expect(await loadEntry(to.db, admin, id, editing)).toEqual(before)
    expect(await loadEntry(to.db, admin, second.entry.id, editing)).toMatchObject({ entry: { title: 'Second' }, fields: { about: { lead: 'New' } }, blocks })
  }, 90_000)

  it('moves a site of sixty entries, and says at once when a file is too big for D1', async () => {
    await createEntry(from.db, admin, { type: 'note', slug: 'note', title: 'Note', body: '' }, { sanitize })
    const file = JSON.parse(JSON.stringify(await exportContent(from.db, admin, { types: ['note'] }))) as ContentArchive
    const many = (count: number): ContentArchive => ({ ...file, entries: Array.from({ length: count }, (_, index) => ({ ...file.entries[0]!, id: crypto.randomUUID(), slug: `note-${index}` })) })
    const total = async () => (await listEntries(to.db, admin, { types: ['note'], withTotal: true })).total
    const sixty = many(60), keep = { sanitize, onConflict: 'keep' } as const
    let job = await startImport(to.db, admin, sixty, keep)
    while (job.state === 'applying') job = await continueImport(to.db, admin, job.id, sixty, { sanitize })
    await publishImport(to.db, admin, job.id, { sanitize })
    expect(await total()).toBe(60)
    await undoImport(to.db, admin, job.id, { sanitize })

    const large = many(230), { tooBig, conflicts } = await previewImport(to.db, admin, large, keep)
    expect(conflicts).toEqual([])
    if (name === 'PostgreSQL') {
      expect(tooBig).toBeUndefined()
      return
    }
    expect(tooBig).toMatch(/undoing it takes 9\d\d of 900 statements/)
    await expect(startImport(to.db, admin, large, keep)).rejects.toMatchObject({ code: 'limit', detail: tooBig, publicError: { status: 413 } })
  }, 120_000)
})
