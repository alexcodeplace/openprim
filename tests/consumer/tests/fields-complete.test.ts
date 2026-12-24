/**
 * Fields next to content on D1, through the package exports: a version of both in one batch, and values from another site.
 */
import { sql } from 'drizzle-orm'
import { Miniflare } from 'miniflare'
import { afterEach, expect, it } from 'vitest'
import { createD1Client, isD1BatchError, type D1BatchItem } from '@openprim/db/sqlite/d1'
import { createEntry, prepareContentRevisionD1, pushSchema as pushContent, registerContentTypes, resolveContentStatuses, resolveContentType, type Actor, type ContentDb } from '@openprim/content'
import {
  canonicalFieldGroupHash, canonicalFieldsMigrationHash, createFieldTypeRegistry, defineFieldGroup, generateFieldsHeadlessSchema, getValues, isFieldsImportError,
  parseFieldsImport, planFieldsImportD1, planPublishedFieldsImportReverseD1, prepareCaptureFieldsRevisionD1, preparePublishFieldsImportD1, prepareResumeFieldsImportD1,
  prepareReversePublishedFieldsImportD1, prepareStartFieldsImportD1, pushSchema as pushFields, registerFieldGroups, setValues,
  type FieldGroup, type FieldsDb, type FieldsImportCommand, type FieldsImportJournal, type FieldsImportRemappers, type FieldsSchema,
} from '@openprim/fields'

const group: FieldGroup = {
  key: 'profile', title: 'Profile', active: true, location: [[{ parameter: 'entityType', operator: 'eq', value: 'content' }]],
  fields: [{ key: 'headline', name: 'headline', label: 'Headline', type: 'text', required: true, settings: { maxLength: 80 } }],
}
const author: Actor = { userId: 'author', capabilities: ['book.create', 'book.read', 'book.editOwn', 'fields.edit'] }
const context = { actor: author, authorization: { assert: () => {}, assertDefinitionMigration: () => ({ policyVersion: 'policy-1' }) } }

let worker: Miniflare | undefined
afterEach(async () => { await worker?.dispose() })
async function site() {
  worker = new Miniflare({ modules: true, script: 'export default { fetch() { return new Response() } }', d1Databases: ['DB'] })
  const client = createD1Client<FieldsSchema>(await worker.getD1Database('DB') as never)
  const db = client as unknown as ContentDb & FieldsDb
  await pushContent(db)
  await pushFields(db)
  await registerContentTypes(db, [{ key: 'book', name: 'Book', public: true }])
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

it('saves a version of the entry and of its fields together, or neither', async () => {
  const { client, db, entry, version } = await site()
  const type = await resolveContentType(db, 'book'), status = (await resolveContentStatuses(db)).find(({ key }) => key === entry.status)!
  await expect(prepareContentRevisionD1(client as never, { entry, type, status }, { userId: 'stranger', capabilities: [] })).rejects.toMatchObject({ name: 'ContentAuthorizationError' })

  const content = await prepareContentRevisionD1(client as never, { entry, type, status }, author)
  const fields = await prepareCaptureFieldsRevisionD1(client, { entityType: 'content', entityId: entry.id },
    { expectedVersion: version, operationId: 'revision-1', parentRevisionId: content.result.revisionId }, context)
  const both = [...content.items, ...fields.items] as [D1BatchItem, ...D1BatchItem[]]
  const saved = async () => [await client.execute(sql`SELECT id FROM content_revisions`), await client.execute(sql`SELECT parent_revision_id AS id FROM field_revisions`)]
  await expect(client.batch([...both, client.prepare(sql`INSERT INTO no_such_table VALUES (1)`)])).rejects.toSatisfy(isD1BatchError)
  expect(await saved()).toEqual([[], []])
  await client.batch(both)
  expect(await saved()).toEqual([[{ id: content.result.revisionId }], [{ id: content.result.revisionId }]])
})

it('takes in values from another site, and gives back the old ones', async () => {
  const { client, entry, headline } = await site()
  const registry = createFieldTypeRegistry(), limits = { maxBytes: 100_000, maxDefinitions: 100, maxEntities: 100, maxRevisions: 100, maxBlockNodes: 100, maxDepth: 12 }
  const version = { groupKey: 'profile', revision: 1, canonicalHash: await canonicalFieldGroupHash(group), definition: group, createdAt: '2026-08-23T06:00:00.000Z', origin: 'db' }
  const file = {
    version: 1, definitions: { groups: [group], versions: [version], optionsPages: [], blocks: [], blockVersions: [] }, omissions: [],
    entities: [{ sourceRef: { entityType: 'content', entityId: entry.id }, values: { profile: { headline: 'Imported' } }, definitionVersions: { profile: 1 } }],
  }
  const parse = (content: unknown) => parseFieldsImport(new TextEncoder().encode(JSON.stringify(content)), limits, registry)
  await expect(parse({ ...file, passwordCredential: 'x' })).rejects.toSatisfy(isFieldsImportError)

  const code = { version: 'v1', groups: [defineFieldGroup(group)], optionsPages: [], blocks: [] }
  const snapshot = { ...code, canonicalHash: await canonicalFieldsMigrationHash(code) }
  const same = async <T>(value: T) => value
  const remappers: FieldsImportRemappers = { entity: same, user: same, media: same, term: same, reusableBlock: same }
  const plan = await planFieldsImportD1(client, { tenantKey: 'site', entityTypes: ['content'] }, await parse(file), 'replaceMapped', remappers, registry, snapshot, context)
  const command = (journal?: FieldsImportJournal): FieldsImportCommand => ({
    operationId: crypto.randomUUID(), expectedPlanId: plan.planId, expectedManifestHash: plan.manifestHash, scope: plan.scope,
    expectedJournalVersion: journal?.version ?? null, expectedSection: journal?.nextSection ?? null, expectedOffset: journal?.nextOffset ?? null,
  })
  const save = async ({ items, result }: { items: readonly [D1BatchItem, ...D1BatchItem[]]; result: FieldsImportJournal }) => { await client.batch(items); return result }

  let journal = await save(await prepareStartFieldsImportD1(client, plan, { hostSessionId: crypto.randomUUID(), visibility: 'hiddenUntilPublish' }, command(), registry, snapshot, context))
  while (journal.state !== 'staged') journal = await save(await prepareResumeFieldsImportD1(client, journal.importId, 50, command(journal), registry, snapshot, context))
  expect(await headline()).toEqual({ profile: { headline: 'Before' } })
  journal = await save(await preparePublishFieldsImportD1(client, journal.importId, command(journal), registry, snapshot, context))
  expect(await headline()).toEqual({ profile: { headline: 'Imported' } })

  const reverse = await planPublishedFieldsImportReverseD1(client, journal.importId, plan.scope, registry, snapshot, context)
  await save(await prepareReversePublishedFieldsImportD1(client, reverse,
    { ...command(journal), expectedReversePlanId: reverse.reversePlanId, expectedPublishedValueCorpusVersion: reverse.publishedValueCorpusVersion }, registry, snapshot, context))
  expect(await headline()).toEqual({ profile: { headline: 'Before' } })
}, 30_000)
