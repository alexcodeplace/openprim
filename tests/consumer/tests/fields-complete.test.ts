/**
 * Fields next to content on D1, through the package exports: both saved in one go, and values from another site.
 */
import { Miniflare } from 'miniflare'
import { afterEach, expect, it } from 'vitest'
import { d1 } from '@openprim/db/d1'
import { createEntry, defineContentType, listRevisions, pushSchema as pushContent, registerContentTypes, type Actor, type ContentDb } from '@openprim/content'
import { loadEntry, restoreEntryVersion, saveEntry } from '@openprim/content/fields'
import { continueImport, exportContent, publishImport, startImport, type ContentArchive } from '@openprim/content/migrate'
import {
  generateFieldsHeadlessSchema, getValues, pushSchema as pushFields, recordFields, registerFieldGroups, setValues, type FieldGroup, type FieldsDb, type FieldsSchema,
} from '@openprim/fields'
import {
  continueFieldsImport, exportFields, isFieldsImportError, previewFieldsImport, publishFieldsImport, recordFieldsTransfer, startFieldsImport, undoFieldsImport,
  type FieldsExportManifest,
} from '@openprim/fields/migrate'

const group: FieldGroup = {
  key: 'profile', title: 'Profile', active: true, location: [[{ parameter: 'entityType', operator: 'eq', value: 'content' }]],
  fields: [{ key: 'headline', name: 'headline', label: 'Headline', type: 'text', required: true, settings: { maxLength: 80 } }],
}
const book = defineContentType({ key: 'book', name: 'Book', public: true })
const author: Actor = { userId: 'author', capabilities: ['book.create', 'book.read', 'book.editOwn', 'book.manageTerms', 'fields.edit'] }
const context = { actor: author, authorization: { assert: () => {}, assertDefinitionMigration: () => ({ policyVersion: 'policy-1' }) } }

let worker: Miniflare | undefined
afterEach(async () => { await worker?.dispose() })
async function site() {
  worker = new Miniflare({ modules: true, script: 'export default { fetch() { return new Response() } }', d1Databases: ['DB'] })
  const client = d1<FieldsSchema>(await worker.getD1Database('DB') as never)
  const db = client as unknown as ContentDb & FieldsDb
  await pushContent(db)
  await pushFields(db)
  await registerContentTypes(db, [book])
  await registerFieldGroups(db, [group])
  const entry = await createEntry(db, author, { type: 'book', slug: 'first', title: 'First', body: '' }, { sanitize: (html) => html })
  const { version } = await setValues(db, author, { type: 'content', id: entry.id }, { profile: { headline: 'Before' } })
  const headline = async () => (await getValues(db, { type: 'content', id: entry.id })).values
  return { client, db, entry, version, headline }
}

it('describes the groups for an API', async () => {
  const { client } = await site()
  const schema = await generateFieldsHeadlessSchema(client)
  expect(schema.version).toMatch(/^[0-9a-f]{64}$/)
  expect(schema.groups).toMatchObject([{ key: 'profile' }])
})

it('saves the entry together with its fields, or neither, and goes back', async () => {
  const { db, entry } = await site(), sanitize = (html: string) => html, options = { sanitize, fields: recordFields({ sanitize }) }
  const { version } = (await loadEntry(db, author, entry.id, options))!
  expect(await loadEntry(db, { userId: 'stranger', capabilities: [] }, entry.id, options)).toBeNull()

  await expect(saveEntry(db, author, entry.id, { title: 'Second', fields: { profile: { headline: 'x'.repeat(81) } } }, { ...options, version })).rejects.toThrow()
  expect(await loadEntry(db, author, entry.id, options)).toMatchObject({ entry: { title: 'First' }, version })

  const saved = await saveEntry(db, author, entry.id, { title: 'Second', fields: { profile: { headline: 'After' } } }, { ...options, version })
  expect(saved).toMatchObject({ entry: { title: 'Second' }, fields: { profile: { headline: 'After' } } })
  const { items: [before] } = await listRevisions(db, author, entry.id)
  expect(await restoreEntryVersion(db, author, entry.id, before!.id, { ...options, version: saved.version }))
    .toMatchObject({ entry: { title: 'First' }, fields: { profile: { headline: 'Before' } } })
})

it('takes in values from another site, and gives back the old ones', async () => {
  const from = await site(), options = { authorization: context.authorization }
  await setValues(from.db, author, { type: 'content', id: from.entry.id }, { profile: { headline: 'Imported' } })
  const file = JSON.parse(JSON.stringify(await exportFields(from.db, author, { records: [{ type: 'content', id: from.entry.id }] }, options))) as FieldsExportManifest
  await worker!.dispose()

  const { db, entry, headline } = await site()
  // The entry has another id here.
  const input = { file, onConflict: 'replace', remap: { entity: async (ref: { entityType: string }) => ({ ...ref, entityId: entry.id }) } } as const
  await expect(previewFieldsImport(db, author, { ...input, file: { ...file, passwordCredential: 'x' } as FieldsExportManifest }, options)).rejects.toSatisfy(isFieldsImportError)
  expect((await previewFieldsImport(db, author, input, options)).counts).toMatchObject({ entities: 1 })
  let job = await startFieldsImport(db, author, input, options)
  while (job.state === 'applying') job = await continueFieldsImport(db, author, { id: job.id }, options)
  expect(await headline()).toEqual({ profile: { headline: 'Before' } })
  await publishFieldsImport(db, author, { id: job.id }, options)
  expect(await headline()).toEqual({ profile: { headline: 'Imported' } })
  expect(await undoFieldsImport(db, author, { id: job.id }, options)).toEqual({ id: job.id, state: 'undone' })
  expect(await headline()).toEqual({ profile: { headline: 'Before' } })
}, 30_000)

it('moves entries together with their fields to another site', async () => {
  const mover: Actor = { userId: 'mover', capabilities: [...Object.values(book.capabilities), 'content.export', 'content.import', 'fields.edit'] }
  const sanitize = (html: string) => html, fields = recordFieldsTransfer({ authorization: context.authorization, sanitize }), options = { sanitize, fields }
  const from = await site()
  await setValues(from.db, author, { type: 'content', id: from.entry.id }, { profile: { headline: 'Moved' } })
  const file: ContentArchive<FieldsExportManifest> = JSON.parse(JSON.stringify(await exportContent(from.db, mover, { fields })))
  expect(file.fields?.entities).toHaveLength(1)
  await worker!.dispose()

  // The same address is here already, with another id.
  const { db, entry, headline } = await site()
  let job = await startImport(db, mover, file, { ...options, onConflict: 'replace' })
  while (job.state === 'applying') job = await continueImport(db, mover, job.id, file, options)
  expect(await headline()).toEqual({ profile: { headline: 'Before' } })
  await publishImport(db, mover, job.id, options)
  expect(await headline()).toEqual({ profile: { headline: 'Moved' } })
  expect(await loadEntry(db, author, entry.id, { fields: recordFields() })).toMatchObject({ entry: { id: entry.id }, fields: { profile: { headline: 'Moved' } } })
}, 30_000)
