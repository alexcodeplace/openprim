/**
 * What an editor and an administrator do with content, through the package exports and on D1.
 */
import { sql } from 'drizzle-orm'
import { Miniflare } from 'miniflare'
import { afterEach, expect, it } from 'vitest'
import { createD1Client, isD1BatchError, type D1BatchItem } from '@openprim/db/sqlite/d1'
import {
  applyContentTypeChange, compileContentRoutes, createContentType, createEntry, defineContentType, generateContentSchema, getEntry, parseContentImport,
  planContentImport, planPublishedContentImportReverseD1, preparePublishContentImportD1, prepareResumeContentImportD1, prepareReversePublishedContentImportD1,
  prepareStartContentImportD1, previewContentTypeChange, pushSchema, registerContentTypes, resolveContentStatuses, resolveContentType, updateEntry,
  type Actor, type ContentDb, type ContentImportCommand, type ContentImportSession,
} from '@openprim/content'
import { exportContent } from '@openprim/content/migrate'

const book = defineContentType({ key: 'book', name: 'Book', public: true, hierarchical: true, hasArchive: true, rewrite: { slug: 'books', feeds: true, pages: true }, statusKeys: ['draft', 'published'] })
const admin: Actor = { userId: 'admin', capabilities: Object.values(book.capabilities) }
const authorization = { assert: async () => ({ policyVersion: 'policy-1' }) }
const sanitize = (html: string) => html
const limits = { maxBytes: 1_000_000, maxDefinitions: 100, maxEntries: 100, maxRevisions: 100, batchSize: 10 }

const stops: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(stops.splice(0).map((stop) => stop())) })
async function database(types = [book]) {
  const worker = new Miniflare({ modules: true, script: 'export default { fetch() { return new Response() } }', d1Databases: ['DB'] })
  stops.push(() => worker.dispose())
  const client = createD1Client(await worker.getD1Database('DB') as never)
  const db = client as unknown as ContentDb
  await pushSchema(db)
  if (types.length > 0) await registerContentTypes(db, types)
  return { client, db }
}

it('gives a type its addresses and its API description', async () => {
  const { db } = await database()
  const type = await resolveContentType(db, 'book')
  const routes = compileContentRoutes([type])
  expect(routes.match(new URL('https://consumer.test/books/page/2'))).toEqual({ kind: 'archive', typeKey: 'book', page: 2 })
  expect(routes.match(new URL('https://consumer.test/books/parent/child'))).toEqual({ kind: 'single', typeKey: 'book', pathSegments: ['parent', 'child'] })

  const schema = await generateContentSchema({ types: [type], statuses: await resolveContentStatuses(db), taxonomies: [] })
  expect(schema.version).toMatch(/^[0-9a-f]{64}$/)
  expect(schema.operations).toContainEqual(expect.objectContaining({ typeKey: 'book', key: 'create' }))
})

it('changes a type that an administrator made, after showing what that would do', async () => {
  const { db } = await database([])
  await registerContentTypes(db, []) // only the statuses
  const { origin: _origin, ...definition } = book
  await createContentType(db, admin, { definition, operationId: 'create' }, { authorization })
  const strategies = [{ kind: 'reject' }] as const
  const { token, affectedCounts } = await previewContentTypeChange(db, admin, { key: 'book', expectedVersion: 1, patch: { description: 'On paper' }, strategies }, { authorization })
  expect(affectedCounts).toMatchObject({ entries: 0 })
  await applyContentTypeChange(db, admin, { impactToken: token, operationId: 'change', strategies }, { authorization })
  expect(await resolveContentType(db, 'book')).toMatchObject({ description: 'On paper', revision: 2 })
})

it('moves an entry with its history to another site, and takes it back', async () => {
  const from = await database(), to = await database([])
  const entry = await createEntry(from.db, admin, { type: 'book', slug: 'first-book', title: 'First', body: 'Body' }, { sanitize })
  await updateEntry(from.db, admin, entry.id, { title: 'First book' }, { sanitize })
  const file = JSON.stringify(await exportContent(from.db, { ...admin, capabilities: [...Object.values(book.capabilities), 'content.export'] }, { types: ['book'], revisions: true }))
  await expect(parseContentImport(new TextEncoder().encode(JSON.stringify({ ...JSON.parse(file), credentials: { password: 'x' } })), limits)).rejects.toMatchObject({ code: 'validation' })
  const bundle = await parseContentImport(new TextEncoder().encode(file), limits)

  const { client, db } = to
  const plan = await planContentImport(client, admin, authorization, bundle, { scope: { tenantKey: 'site', typeKeys: ['book'] }, conflictPolicy: 'mappedReplacement' })
  expect(plan.conflicts).toEqual([])
  const command = (session: ContentImportSession): ContentImportCommand => ({
    operationId: crypto.randomUUID(), expectedPlanHash: plan.planHash, expectedManifestHash: plan.manifestHash, scope: plan.scope, requiredAuthority: plan.requiredAuthority,
    expectedAuthorizationPolicyVersion: plan.authorizationPolicyVersion, expectedJournalVersion: session.journalVersion, expectedSection: session.nextSection, expectedOffset: session.nextOffset,
  })
  const save = async ({ items, result }: { items: readonly [D1BatchItem, ...D1BatchItem[]]; result: ContentImportSession }) => { await client.batch(items); return result }
  const entries = () => client.execute(sql`SELECT id FROM content_entries`)

  let session = await save(await prepareStartContentImportD1(client as never, admin, authorization, bundle,
    { plan, staging: { hostSessionId: crypto.randomUUID(), visibility: 'hiddenUntilPublish' }, operationId: 'start' }))
  while (session.state !== 'staged') session = await save(await prepareResumeContentImportD1(client as never, admin, authorization, bundle, session.id, command(session), { sanitize }))
  expect(await entries()).toEqual([])

  const publish = await preparePublishContentImportD1(client as never, admin, authorization, session.id, command(session))
  await expect(client.batch([...publish.items, client.prepare(sql`INSERT INTO no_such_table VALUES (1)`)])).rejects.toSatisfy(isD1BatchError)
  expect(await entries()).toEqual([])
  session = await save(publish)
  expect(await getEntry(db, admin, { type: 'book', slug: 'first-book' })).toMatchObject({ id: entry.id, title: 'First book' })

  const reversePlan = await planPublishedContentImportReverseD1(client, admin, authorization, session.id,
    { scope: plan.scope, requiredAuthority: plan.requiredAuthority, expectedPolicyVersion: plan.authorizationPolicyVersion })
  await save(await prepareReversePublishedContentImportD1(client as never, admin, authorization, reversePlan,
    { ...command(session), expectedReversePlanHash: reversePlan.reversePlanHash, expectedPublishedCorpusVersion: reversePlan.publishedCorpusVersion }))
  expect(await entries()).toEqual([])
}, 30_000)
