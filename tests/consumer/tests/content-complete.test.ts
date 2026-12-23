import { sql } from 'drizzle-orm'
import { Miniflare } from 'miniflare'
import { describe, expect, it } from 'vitest'
import { createD1Client, isD1BatchError, type D1BatchItem } from '@openprim/db/sqlite/d1'
import {
  canonicalContentMigrationHash,
  compileContentRoutes,
  createDbContentImportJournal,
  contentModelForwardMigrationSql,
  defineContentStatus,
  defineContentType,
  generateContentSchema,
  isContentImportError,
  normalizeContentTypeDefinition,
  normalizeContentStatusDefinition,
  parseContentImport,
  planContentImport,
  planPublishedContentImportReverse,
  planPublishedContentImportReverseD1,
  predictPublishedContentImportCorpus,
  preparePublishContentImportD1,
  prepareResumeContentImportD1,
  prepareReversePublishedContentImportD1,
  prepareRollbackContentImportD1,
  prepareStartContentImportD1,
  type ContentExportBundle,
  type ContentImportAuthorization,
  type ContentImportCommand,
  type ContentImportPlan,
  type ContentImportSession,
  type ContentPrincipal,
  type ContentSchemaSources,
  type ContentStatusDefinition,
  type ContentTypeCapabilities,
  type ContentTypeDefinition,
  type ContentTypeLabels,
  type ResolvedContentStatus,
  type ResolvedContentType,
} from '@openprim/content'

function labels(): ContentTypeLabels {
  return {
    name: 'Books', singularName: 'Book', menuName: 'Books', nameAdminBar: 'Book',
    addNew: 'Add New', addNewItem: 'Add New Book', editItem: 'Edit Book', newItem: 'New Book',
    viewItem: 'View Book', viewItems: 'View Books', searchItems: 'Search Books', notFound: 'Not found',
    notFoundInTrash: 'Not found in trash', parentItemColon: 'Parent Book:', allItems: 'All Books',
    archives: 'Book Archives', attributes: 'Book Attributes', insertIntoItem: 'Insert into Book',
    uploadedToThisItem: 'Uploaded to Book', featuredImage: 'Featured image', setFeaturedImage: 'Set featured image',
    removeFeaturedImage: 'Remove featured image', useFeaturedImage: 'Use featured image', filterItemsList: 'Filter list',
    filterByDate: 'Filter by date', itemsListNavigation: 'List navigation', itemsList: 'Items list',
    itemPublished: 'Published', itemPublishedPrivately: 'Published privately', itemRevertedToDraft: 'Reverted to draft',
    itemScheduled: 'Scheduled', itemUpdated: 'Updated', itemLink: 'Item link', itemLinkDescription: 'Item link description',
  }
}

function capabilities(): ContentTypeCapabilities {
  return {
    manageType: 'content.manageType', migrateAll: 'content.migrateAll', manageTerms: 'content.manageTerms', create: 'content.create', read: 'content.read',
    readPrivate: 'content.readPrivate', readProtected: 'content.readProtected', editOwn: 'content.editOwn', editOthers: 'content.editOthers',
    editPrivate: 'content.editPrivate', editPublished: 'content.editPublished', publish: 'content.publish', deleteOwn: 'content.deleteOwn',
    deleteOthers: 'content.deleteOthers', deletePrivate: 'content.deletePrivate', deletePublished: 'content.deletePublished',
  }
}

function contentType(): ContentTypeDefinition {
  return {
    key: 'book', labels: labels(), public: true, hierarchical: true, excludeFromSearch: false, publiclyQueryable: true,
    showUi: true, showInMenu: true, showInNavMenus: true, showInAdminBar: true, capabilities: capabilities(),
    supports: ['title', 'editor', 'revisions'], taxonomies: [], hasArchive: true, rewrite: { slug: 'books', feeds: true, pages: true },
    queryVariable: 'book', canExport: true, deleteWithAuthor: false,
    rest: { base: 'books', namespace: 'content/v1', revisions: true, autosaves: true },
    defaultTemplateKey: 'book-default', statusKeys: ['draft', 'published'], active: true,
  }
}

function status(key: 'draft' | 'published'): ContentStatusDefinition {
  const published = key === 'published'
  return {
    key, label: published ? 'Published' : 'Draft', published, internal: false, excludeFromSearch: !published, publiclyQueryable: published,
    showInAdminAll: true, showInAdminStatusFilter: true,
    dateLabel: published ? 'published' : 'lastModified', transitionInput: published ? 'publishedAt' : 'none',
  }
}

function resolvedType(): ResolvedContentType {
  return { ...defineContentType(contentType()), version: 1, revision: 1, canonicalHash: 'a'.repeat(64) }
}

function resolvedStatus(key: 'draft' | 'published'): ResolvedContentStatus {
  return { ...defineContentStatus(status(key)), version: 1, revision: 1, active: true, canonicalHash: (key === 'draft' ? 'b' : 'c').repeat(64) }
}

describe('content complete public consumer acceptance', () => {
  it('publishes every frozen D1 import builder and predictor from the package barrel', () => {
    expect([
      prepareStartContentImportD1,
      prepareResumeContentImportD1,
      predictPublishedContentImportCorpus,
      preparePublishContentImportD1,
      prepareRollbackContentImportD1,
      planPublishedContentImportReverseD1,
      prepareReversePublishedContentImportD1,
    ]).toEqual([
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
    ])
  })

  it('drives registry, routes, and generated headless schema through the public barrel only', async () => {
    const type = resolvedType()
    const statuses = [resolvedStatus('draft'), resolvedStatus('published')]
    const routes = compileContentRoutes([type])
    expect(routes.match(new URL('https://consumer.test/books/page/2'))).toEqual({ kind: 'archive', typeKey: 'book', page: 2 })
    expect(routes.match(new URL('https://consumer.test/books/parent/child'))).toEqual({ kind: 'single', typeKey: 'book', pathSegments: ['parent', 'child'] })

    const sources: ContentSchemaSources = { types: [type], statuses, taxonomies: [] }
    const first = await generateContentSchema(sources)
    const second = await generateContentSchema(sources)
    expect(first).toEqual(second)
    expect(first.version).toMatch(/^[0-9a-f]{64}$/)
    expect(first.types).toEqual([expect.objectContaining({ key: 'book' })])
    expect(first.operations.some((operation) => operation.typeKey === 'book' && operation.key === 'create')).toBe(true)
    expect(first.operations.some((operation) => operation.typeKey === 'book' && operation.key === 'restoreRevision')).toBe(true)
  })

  it('rejects credential-bearing native import bytes through the public parser', async () => {
    const malicious = new TextEncoder().encode(JSON.stringify({
      version: 1, generatedAt: '2026-08-23T00:00:00.000Z', types: [], statuses: [], taxonomies: [], terms: [], entries: [], revisions: [],
      credentials: { password: 'must-not-cross-the-seam' },
    }))
    try {
      await parseContentImport(malicious, { maxBytes: 100_000, maxDefinitions: 100, maxEntries: 100, maxRevisions: 100, batchSize: 10 })
      throw new Error('expected malicious bundle to reject')
    } catch (error) {
      expect(isContentImportError(error)).toBe(true)
      expect(error).toMatchObject({ code: 'validation' })
    }
  })
})

const d1Fixed = '2026-08-23T00:00:00.000Z'
const d1EntryId = '11111111-1111-4111-8111-111111111111'
const d1RevisionId = '22222222-2222-4222-8222-222222222222'
const d1Principal: ContentPrincipal = Object.freeze({ id: 'admin', capabilities: new Set(Object.values(capabilities())) })
const d1Authorization: ContentImportAuthorization = Object.freeze({ assert: async () => ({ policyVersion: 'policy-1' }) })

async function d1Bundle(): Promise<ContentExportBundle> {
  const definition = normalizeContentTypeDefinition({ ...contentType(), statusKeys: ['draft'] })
  const statusDefinition = normalizeContentStatusDefinition(status('draft'))
  const typeHash = await canonicalContentMigrationHash(definition)
  const statusHash = await canonicalContentMigrationHash(statusDefinition)
  return JSON.parse(JSON.stringify({
    version: 1, generatedAt: d1Fixed,
    types: [{ key: 'book', origin: 'db', version: 1, revision: 1, active: true, canonicalHash: typeHash, definition, versions: [{ revision: 1, canonicalHash: typeHash, definition, origin: 'db', createdAt: d1Fixed }] }],
    statuses: [{ key: 'draft', origin: 'db', version: 1, revision: 1, active: true, canonicalHash: statusHash, definition: statusDefinition, versions: [{ revision: 1, canonicalHash: statusHash, definition: statusDefinition, origin: 'db', createdAt: d1Fixed }] }],
    taxonomies: [], terms: [],
    entries: [{ id: d1EntryId, slug: 'first-book', type: 'book', title: 'First Book', body: 'Body', status: 'draft', visibility: 'public', publishedAt: null, author: 'admin', createdAt: d1Fixed, updatedAt: d1Fixed, parentId: null, menuOrder: 0, templateKey: 'book-default', excerpt: 'Excerpt', featuredMedia: null, commentStatus: 'open', pingStatus: 'closed', sticky: false, format: null, deletedAt: null, lastEditedBy: 'admin', typeDefinitionRevision: 1, statusDefinitionRevision: 1, termIds: [] }],
    revisions: [{ id: d1RevisionId, entryId: d1EntryId, seq: 1, title: 'First Book', body: 'Body', slug: 'first-book', type: 'book', termIds: [], editor: 'admin', createdAt: d1Fixed }],
  })) as ContentExportBundle
}

function d1Command(plan: ContentImportPlan, session: ContentImportSession, operationId: string): ContentImportCommand {
  return Object.freeze({ operationId, expectedPlanHash: plan.planHash, expectedManifestHash: plan.manifestHash, scope: plan.scope, requiredAuthority: plan.requiredAuthority, expectedAuthorizationPolicyVersion: plan.authorizationPolicyVersion, expectedJournalVersion: session.journalVersion, expectedSection: session.nextSection, expectedOffset: session.nextOffset })
}

async function createContentD1Fixture() {
  const miniflare = new Miniflare({ modules: true, script: `export default { fetch(){ return new Response('ok') } }`, d1Databases: { DB: '00000000-0000-4000-8000-000000000053' } })
  const binding = await miniflare.getD1Database('DB')
  await binding.exec(`CREATE TABLE content_entries (id TEXT PRIMARY KEY, slug TEXT NOT NULL, type TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL, visibility TEXT NOT NULL, published_at TEXT, author TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`)
  for (const statement of contentModelForwardMigrationSql('d1')) await binding.prepare(statement).run()
  await binding.prepare(`CREATE TABLE content_revisions (seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,entry_id TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,slug TEXT NOT NULL,type TEXT NOT NULL,term_ids TEXT NOT NULL,snapshot TEXT,editor TEXT NOT NULL,created_at TEXT NOT NULL,host_session_id TEXT)`).run()
  await binding.prepare(`CREATE TABLE content_taxonomies (key TEXT PRIMARY KEY,definition TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL)`).run()
  await binding.prepare(`CREATE TABLE content_terms (id TEXT PRIMARY KEY,taxonomy TEXT NOT NULL,slug TEXT NOT NULL,name TEXT NOT NULL,parent_id TEXT,depth INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,host_session_id TEXT)`).run()
  await binding.prepare(`CREATE TABLE content_entry_terms (entry_id TEXT NOT NULL,term_id TEXT NOT NULL,PRIMARY KEY(entry_id,term_id))`).run()
  return { miniflare, client: createD1Client(binding as never) }
}

type ConsumerD1Client = ReturnType<typeof createD1Client>
async function d1Plan(client: ConsumerD1Client, bundle: ContentExportBundle): Promise<ContentImportPlan> {
  const plan = await planContentImport(client as never, d1Authorization, d1Principal, bundle, { scope: { tenantKey: 'tenant-1', typeKeys: ['book'] }, conflictPolicy: 'mappedReplacement' })
  expect(plan.conflicts).toEqual([])
  return plan
}
async function d1Start(client: ConsumerD1Client, bundle: ContentExportBundle, plan: ContentImportPlan, suffix: string): Promise<ContentImportSession> {
  const contribution = await prepareStartContentImportD1(client as never, d1Authorization, d1Principal, bundle, { plan, staging: { hostSessionId: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${suffix}`, visibility: 'hiddenUntilPublish' }, operationId: `start:${suffix}` })
  await client.batch(contribution.items)
  return contribution.result
}
const clean = { sanitize: (html: string) => html }
async function d1Stage(client: ConsumerD1Client, bundle: ContentExportBundle, plan: ContentImportPlan, initial: ContentImportSession): Promise<ContentImportSession> {
  let session = initial
  let batch = 0
  while (session.state !== 'staged') {
    const contribution = await prepareResumeContentImportD1(client as never, d1Authorization, d1Principal, bundle, session.id, d1Command(plan, session, `main:resume:${++batch}`), clean)
    await client.batch(contribution.items)
    session = contribution.result
  }
  return session
}
async function d1Count(client: ConsumerD1Client, table: string): Promise<number> {
  const [row] = await client.execute<{ count: number }>(sql.raw(`SELECT COUNT(*) AS count FROM ${table}`))
  return Number(row?.count)
}

describe('content D1 import public-seam acceptance', () => {
  it('atomically composes the full lifecycle with predictor parity, replay, stale guards, and concurrency', async () => {
    const fixture = await createContentD1Fixture()
    const { client } = fixture
    try {
      const bundle = await d1Bundle()
      const plan = await d1Plan(client, bundle)
      const start = await d1Start(client, bundle, plan, '1')
      expect(await d1Count(client, 'content_entries')).toBe(0)
      const raceCommand = d1Command(plan, start, 'resume:race')
      const raceA = await prepareResumeContentImportD1(client as never, d1Authorization, d1Principal, bundle, start.id, raceCommand, clean)
      const raceB = await prepareResumeContentImportD1(client as never, d1Authorization, d1Principal, bundle, start.id, raceCommand, clean)
      const raced = await Promise.allSettled([client.batch(raceA.items), client.batch(raceB.items)])
      expect(raced.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
      expect(raced.filter((result) => result.status === 'rejected')).toHaveLength(1)
      expect(raced.find((result) => result.status === 'rejected')).toMatchObject({ reason: expect.toSatisfy(isD1BatchError) })
      const staged = await d1Stage(client, bundle, plan, raceA.result)
      expect(await d1Count(client, 'content_entries')).toBe(0)
      const journal = createDbContentImportJournal()
      const predicted = await predictPublishedContentImportCorpus(client as never, staged)

      const stalePublish = await preparePublishContentImportD1(client as never, d1Authorization, d1Principal, staged.id, d1Command(plan, staged, 'publish:stale'))
      await client.execute(sql`UPDATE content_import_journal SET next_offset=1 WHERE import_id=${staged.id}`)
      await expect(client.batch(stalePublish.items)).rejects.toSatisfy(isD1BatchError)
      expect(await d1Count(client, 'content_entries')).toBe(0)
      expect(await d1Count(client, 'content_definition_versions')).toBe(0)
      await client.execute(sql`UPDATE content_import_journal SET next_offset=0 WHERE import_id=${staged.id}`)

      const corpusPublish = await preparePublishContentImportD1(client as never, d1Authorization, d1Principal, staged.id, d1Command(plan, staged, 'publish:corpus-stale'))
      await client.execute(sql`INSERT INTO content_status_definitions (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at) VALUES ('intruder','code',1,1,1,${'f'.repeat(64)},'{}',${d1Fixed},${d1Fixed})`)
      await expect(client.batch(corpusPublish.items)).rejects.toSatisfy(isD1BatchError)
      expect(await d1Count(client, 'content_definition_versions')).toBe(0)
      await client.execute(sql`DELETE FROM content_status_definitions WHERE key='intruder'`)

      const publishCommand = d1Command(plan, staged, 'publish:main')
      const publish = await preparePublishContentImportD1(client as never, d1Authorization, d1Principal, staged.id, publishCommand)
      await expect(client.batch([...publish.items, client.prepare(sql`INSERT INTO missing_final_participant VALUES (1)`)] as [D1BatchItem, ...D1BatchItem[]])).rejects.toSatisfy(isD1BatchError)
      expect(await d1Count(client, 'content_entries')).toBe(0)
      expect(await d1Count(client, 'content_definition_versions')).toBe(0)
      expect((await client.execute<{ state: string }>(sql`SELECT state FROM content_import_journal WHERE import_id=${staged.id}`))[0]?.state).toBe('staged')
      await client.batch(publish.items)
      expect(publish.result.publishedCorpusVersion).toBe(predicted)
      expect(await d1Count(client, 'content_entries')).toBe(1)
      const replay = await preparePublishContentImportD1(client as never, d1Authorization, d1Principal, staged.id, publishCommand)
      expect(replay.result).toEqual(publish.result)
      await client.batch(replay.items)
      expect(await d1Count(client, 'content_entries')).toBe(1)

      await expect(planPublishedContentImportReverse(client as never, journal, d1Authorization, d1Principal, publish.result.id, {
        scope: plan.scope,
        requiredAuthority: plan.requiredAuthority,
        expectedPolicyVersion: plan.authorizationPolicyVersion,
      })).rejects.toThrow(/active transaction/)
      expect(await d1Count(client, 'content_entries')).toBe(1)

      const reversePlan = await planPublishedContentImportReverseD1(
        client,
        d1Authorization,
        d1Principal,
        publish.result.id,
        {
          scope: plan.scope,
          requiredAuthority: plan.requiredAuthority,
          expectedPolicyVersion: plan.authorizationPolicyVersion,
        },
      )
      const reverseCommand = {
        ...d1Command(plan, publish.result, 'reverse:main'),
        expectedReversePlanHash: reversePlan.reversePlanHash,
        expectedPublishedCorpusVersion: reversePlan.publishedCorpusVersion,
      }
      const reverse = await prepareReversePublishedContentImportD1(
        client as never,
        d1Authorization,
        d1Principal,
        reversePlan,
        reverseCommand,
      )
      await expect(client.batch([
        ...reverse.items,
        client.prepare(sql`INSERT INTO missing_reverse_participant VALUES (1)`),
      ] as [D1BatchItem, ...D1BatchItem[]])).rejects.toSatisfy(isD1BatchError)
      expect(await d1Count(client, 'content_entries')).toBe(1)
      expect((await client.execute<{ state: string }>(
        sql`SELECT state FROM content_import_journal WHERE import_id=${publish.result.id}`,
      ))[0]?.state).toBe('published')

      await client.batch(reverse.items)
      expect(reverse.result).toMatchObject({
        id: publish.result.id,
        state: 'reversed',
        journalVersion: String(Number(publish.result.journalVersion) + 2),
      })
      expect(await d1Count(client, 'content_entries')).toBe(0)
      expect(await d1Count(client, 'content_type_definitions')).toBe(0)
      expect(await d1Count(client, 'content_status_definitions')).toBe(0)
      expect(await d1Count(client, 'content_definition_versions')).toBe(0)
      expect(await d1Count(client, 'content_revisions')).toBe(0)

      const reverseReplay = await prepareReversePublishedContentImportD1(
        client as never,
        d1Authorization,
        d1Principal,
        reversePlan,
        reverseCommand,
      )
      expect(reverseReplay.result).toEqual(reverse.result)
      await client.batch(reverseReplay.items)
      expect(await d1Count(client, 'content_entries')).toBe(0)
    } finally { await fixture.miniflare.dispose() }
  }, 30_000)

  it('reuses an identical immutable definition version during D1 publication', async () => {
    const fixture = await createContentD1Fixture()
    const { client } = fixture
    try {
      const bundle = await d1Bundle()
      const definition = normalizeContentTypeDefinition({ ...contentType(), statusKeys: ['draft'] })
      const typeKey = 'book'
      const version = {
        revision: 1,
        canonicalHash: await canonicalContentMigrationHash(definition),
        definition,
        origin: 'db' as const,
        createdAt: d1Fixed,
      }
      await client.execute(sql`INSERT INTO content_definition_versions (definition_kind,definition_key,revision,canonical_hash,definition,origin,created_at) VALUES ('type',${typeKey},${version.revision},${version.canonicalHash},${JSON.stringify(version.definition)},${version.origin},${version.createdAt})`)
      const plan = await d1Plan(client, bundle)
      const staged = await d1Stage(client, bundle, plan, await d1Start(client, bundle, plan, '2'))
      const publish = await preparePublishContentImportD1(client as never, d1Authorization, d1Principal, staged.id, d1Command(plan, staged, 'publish:identical-version'))
      await client.batch(publish.items)
      expect(publish.result.state).toBe('published')
      expect(await d1Count(client, 'content_definition_versions')).toBe(2)
      expect((await client.execute<{ origin: string; hostSessionId: string | null }>(sql`SELECT origin,host_session_id AS "hostSessionId" FROM content_definition_versions WHERE definition_kind='type' AND definition_key=${typeKey} AND revision=${version.revision}`))[0]).toEqual({ origin: version.origin, hostSessionId: null })
    } finally { await fixture.miniflare.dispose() }
  }, 30_000)

  it('releases hidden D1 staging after unrelated canonical corpus drift', async () => {
    const fixture = await createContentD1Fixture()
    const { client } = fixture
    try {
      const bundle = await d1Bundle()
      const plan = await d1Plan(client, bundle)
      const started = await d1Start(client, bundle, plan, '3')
      const resumed = await prepareResumeContentImportD1(client as never, d1Authorization, d1Principal, bundle, started.id, d1Command(plan, started, 'rollback:resume'), clean)
      await client.batch(resumed.items)
      await client.execute(sql`INSERT INTO content_status_definitions (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at) VALUES ('cleanup-drift','code',1,1,1,${'d'.repeat(64)},'{}',${d1Fixed},${d1Fixed})`)
      const rollback = await prepareRollbackContentImportD1(client as never, d1Authorization, d1Principal, resumed.result.id, d1Command(plan, resumed.result, 'rollback:cleanup-drift'))
      await client.batch(rollback.items)
      expect(rollback.result.state).toBe('rolledBack')
      expect(await d1Count(client, 'content_entries')).toBe(0)
      expect((await client.execute<{ state: string }>(sql`SELECT state FROM content_import_journal WHERE import_id=${resumed.result.id}`))[0]?.state).toBe('rolledBack')
      expect((await client.execute<{ key: string }>(sql`SELECT key FROM content_status_definitions WHERE key='cleanup-drift'`))[0]?.key).toBe('cleanup-drift')
    } finally { await fixture.miniflare.dispose() }
  }, 30_000)
})
