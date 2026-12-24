import { sql } from 'drizzle-orm'
import type { Actor } from '@openprim/util/actor'
import { Miniflare } from 'miniflare'
import { describe, expect, it } from 'vitest'
import { createD1Client, type D1Client } from '@openprim/db/sqlite/d1'
import type { DefinitionD1Dependencies } from './definition-change-d1.js'
import {
  prepareApplyContentCodeReconciliationD1,
  preparePreviewContentCodeReconciliationD1,
  prepareReadContentCodeRegistryVersionD1,
} from './definition-code-d1.js'
import { startPg } from './pg-harness.js'
import { canonicalContentMigrationHash } from './canonical-hash.js'
import { pushSchema } from './tables.js'
import { validateContentParent } from './hierarchy.js'
import { contentSchema } from './schema.js'
import {
  applyContentCodeReconciliation,
  applyContentStatusChange,
  applyContentTypeChange,
  contentBackupDestinationHash,
  previewContentCodeReconciliation,
  readContentCodeRegistryVersion,
  previewContentStatusChange,
  previewContentTypeChange,
  restoreContentBackup,
  type ContentBackupManifest,
  type ContentBackupPayload,
  type ContentBackupStore,
  type ContentDefinitionAuthorization,
  type ContentDefinitionEvent,
  type OnDefinitionChange,
} from './definition-lifecycle.js'
import {
  ContentDefinitionError,
  createContentType,
  defineContentType,
  resolveContentType,
  type ContentDefinitionExecutor,
  type ContentTypeCapabilities,
  type ContentTypeDefinition,
  type ContentTypeLabels,
} from './registry.js'
import {
  createContentStatus,
  defineContentStatus,
  resolveContentStatus,
  type ContentStatusDefinition,
} from './status.js'

interface TestD1Statement {
  bind(...values: unknown[]): TestD1Statement
  run(): Promise<unknown>
  all(): Promise<{ results: unknown[] }>
}
interface TestD1Binding {
  prepare(query: string): TestD1Statement
  exec(query: string): Promise<unknown>
}
function execD1(binding: TestD1Binding, statement: string): Promise<unknown> {
  return binding.exec(statement.replace(/\s+/g, ' ').trim())
}

interface Fixture {
  name: 'd1' | 'postgres'
  db: ContentDefinitionExecutor
  close(): Promise<void>
}

async function d1Fixture(): Promise<Fixture & { db: D1Client<typeof contentSchema> }> {
  const mf = new Miniflare({
    modules: true,
    script: `export default { fetch() { return new Response('ok') } }`,
    d1Databases: { DB: '00000000-0000-4000-8000-000000000031' },
  })
  const binding = await mf.getD1Database('DB') as unknown as TestD1Binding
  const db = createD1Client(binding, { schema: contentSchema })
  await pushSchema(db)
  return { name: 'd1', db, close: () => mf.dispose() }
}

async function pgFixture() {
  const pg = await startPg()
  await pushSchema(pg.db)
  const db: ContentDefinitionExecutor = {
    execute: <Row extends Record<string, unknown> = Record<string, unknown>>(query: import('drizzle-orm').SQLWrapper) =>
      pg.db.transaction((tx) => tx.execute<Row>(query)),
  }
  return { name: 'postgres' as const, db, transaction: pg.db.transaction, close: () => pg.stop() }
}

async function waitForRestoreWriteBarrier(db: ContentDefinitionExecutor, key: number): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const [row] = await db.execute<{ waiting: boolean }>(sql`SELECT EXISTS (
      SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = ${key} AND NOT granted
    ) AS waiting`)
    if (row?.waiting) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('restore did not reach its guarded PostgreSQL write')
}

async function exercisePostgresRestoreAncestry() {
  const pg = await startPg()
  try {
    await pushSchema(pg.db)
    const child = '22222222-2222-4222-8222-222222222222'
    const parent = '11111111-1111-4111-8111-111111111111'
    const ancestor = '33333333-3333-4333-8333-333333333333'
    const today = '2026-08-21T12:00:00.000Z'
    const fx = effects()
    await pg.db.transaction(async db => {
      await seedDefinitions({ name: 'postgres', db, close: pg.stop }, fx)
      await seedEntries(db)
      await db.execute(sql`UPDATE content_entries SET parent_id = NULL WHERE id = ${child}`)
      await db.execute(sql`UPDATE content_entries SET parent_id = ${child} WHERE id = ${parent}`)
      await db.execute(sql`INSERT INTO content_entries
        (id,slug,type,title,body,status,visibility,author,created_at,updated_at,last_edited_by)
        VALUES (${ancestor},'ancestor','book','Ancestor','','review','private','author-a',${today},${today},'author-a')`)
    })
    const payload: ContentBackupPayload = {
      version: 1, entries: [{ id: child, parentId: parent }, { id: parent, parentId: ancestor }],
    }
    const backups = restorableBackups(payload)
    const manifest = await pg.db.transaction(db => backups.verify(db, 'ancestry-backup', 'scope', 'v1', 'hash', { entries: 2 }))
    const destinationCorpusHash = await pg.db.transaction(db => contentBackupDestinationHash(db, payload))
    const input = { manifest, destinationCorpusHash, operationId: 'postgres:restore-ancestry' }
    await pg.db.execute(sql`UPDATE content_entries SET parent_id = ${child} WHERE id = ${ancestor}`)
    await expect(pg.db.transaction(db => contentBackupDestinationHash(db, payload)))
      .rejects.toMatchObject({ code: 'backup-mismatch', detail: expect.stringContaining('cyclic') })
    await expect(pg.db.transaction(db => restoreContentBackup(db, actor, input, authorization(), fx, { backups })))
      .rejects.toMatchObject({ code: 'backup-mismatch', detail: expect.stringContaining('cyclic') })
    await pg.db.execute(sql`UPDATE content_entries SET parent_id = NULL, type = 'other' WHERE id = ${ancestor}`)
    await expect(pg.db.transaction(db => contentBackupDestinationHash(db, payload)))
      .rejects.toMatchObject({ code: 'backup-mismatch', detail: expect.stringContaining('live ancestor') })
    await pg.db.execute(sql`UPDATE content_entries SET type = 'book' WHERE id = ${ancestor}`)
    const barrierKey = 719813
    await pg.db.execute(sql.raw(`CREATE FUNCTION pause_restore_parent_write() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_advisory_xact_lock(${barrierKey});
        RETURN NEW;
      END
    $$`))
    await pg.db.execute(sql`CREATE TRIGGER restore_parent_write BEFORE UPDATE OF parent_id ON content_entries
      FOR EACH ROW WHEN (NEW.slug = 'child-book') EXECUTE FUNCTION pause_restore_parent_write()`)
    await pg.db.execute(sql.raw(`CREATE FUNCTION try_restore_ancestor_edit(target_id uuid, new_parent uuid)
      RETURNS boolean LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE content_entries SET parent_id = new_parent WHERE id = target_id;
        RETURN TRUE;
      EXCEPTION WHEN lock_not_available THEN
        RETURN FALSE;
      END
    $$`))

    const type = await pg.db.transaction(db => resolveContentType(db, 'book'))
    const pending: { restore?: ReturnType<typeof restoreContentBackup> } = {}
    try {
      await expect(pg.dbB.transaction(async writer => {
        await writer.execute(sql`SELECT pg_advisory_xact_lock(${barrierKey})`)
        pending.restore = pg.db.transaction(async db => {
          await db.execute(sql`SET LOCAL deadlock_timeout = '5s'`)
          return restoreContentBackup(db, actor, input, authorization(), fx, { backups })
        })
        void pending.restore.catch(() => {})
        await waitForRestoreWriteBarrier(writer, barrierKey)
        await writer.execute(sql`SET LOCAL lock_timeout = '500ms'`)
        expect(await writer.execute(sql`SELECT try_restore_ancestor_edit(${ancestor}, ${child}) AS applied`))
          .toEqual([{ applied: false }])
        return validateContentParent(writer, { entryId: ancestor, type, parentId: child })
      })).rejects.toMatchObject({ cause: { code: '55P03' } })
    } finally {
      await pending.restore?.catch(() => {})
    }
    if (!pending.restore) throw new Error('PostgreSQL restore did not start')
    const restored = await pending.restore
    expect(restored.restoredCounts).toEqual({ entries: 2 })
    await expect(pg.dbB.transaction(writer => validateContentParent(writer, { entryId: ancestor, type, parentId: child })))
      .rejects.toMatchObject({ code: 'cycle' })
    expect(await pg.db.transaction(db => db.execute(sql`SELECT id, parent_id FROM content_entries ORDER BY id`))).toEqual([
      { id: parent, parent_id: ancestor }, { id: child, parent_id: parent }, { id: ancestor, parent_id: null },
    ])
    expect(fx.events.filter(event => event.kind === 'backupRestored')).toHaveLength(1)
  } finally {
    await pg.stop()
  }
}

function labels(name = 'Book'): ContentTypeLabels {
  return {
    name: `${name}s`, singularName: name, menuName: `${name}s`, nameAdminBar: name,
    addNew: 'Add New', addNewItem: `Add New ${name}`, editItem: `Edit ${name}`, newItem: `New ${name}`,
    viewItem: `View ${name}`, viewItems: `View ${name}s`, searchItems: `Search ${name}s`, notFound: 'Not found',
    notFoundInTrash: 'Not found in trash', parentItemColon: `Parent ${name}:`, allItems: `All ${name}s`,
    archives: `${name} Archives`, attributes: `${name} Attributes`, insertIntoItem: `Insert into item`,
    uploadedToThisItem: `Uploaded to item`, featuredImage: 'Featured image', setFeaturedImage: 'Set featured image',
    removeFeaturedImage: 'Remove featured image', useFeaturedImage: 'Use featured image', filterItemsList: 'Filter list',
    filterByDate: 'Filter by date', itemsListNavigation: 'List navigation', itemsList: 'Items list', itemPublished: 'Published',
    itemPublishedPrivately: 'Published privately', itemRevertedToDraft: 'Reverted', itemScheduled: 'Scheduled',
    itemUpdated: 'Updated', itemLink: 'Item link', itemLinkDescription: 'Item link description',
  }
}
function capabilities(): ContentTypeCapabilities {
  return {
    manageType: 'manage_type', migrateAll: 'migrate_all', manageTerms: 'manage_terms', create: 'create', read: 'read',
    readPrivate: 'read_private', readProtected: 'read_protected', editOwn: 'edit_own', editOthers: 'edit_others',
    editPrivate: 'edit_private', editPublished: 'edit_published', publish: 'publish', deleteOwn: 'delete_own',
    deleteOthers: 'delete_others', deletePrivate: 'delete_private', deletePublished: 'delete_published',
  }
}
function typeDefinition(key = 'book', overrides: Partial<ContentTypeDefinition> = {}): ContentTypeDefinition {
  return {
    key, labels: labels(key === 'book' ? 'Book' : 'Shadow'), public: false, hierarchical: true,
    excludeFromSearch: true, publiclyQueryable: false, showUi: true, showInMenu: true, showInNavMenus: false,
    showInAdminBar: true, capabilities: capabilities(), supports: ['title', 'editor', 'excerpt', 'pageAttributes'],
    taxonomies: [], hasArchive: false, rewrite: false, queryVariable: false, canExport: true, deleteWithAuthor: false,
    rest: false, defaultTemplateKey: 'generic', statusKeys: ['draft', 'review'], active: true, ...overrides,
  }
}
function statusDefinition(key: string, overrides: Partial<ContentStatusDefinition> = {}): ContentStatusDefinition {
  return {
    key, label: key === 'draft' ? 'Draft' : 'Review', published: false, internal: false, excludeFromSearch: true,
    publiclyQueryable: false, showInAdminAll: true, showInAdminStatusFilter: true,
    dateLabel: 'lastModified', transitionInput: 'none', ...overrides,
  }
}

const actor: Actor = Object.freeze({ userId: 'admin-1', tenantId: 'tenant-a', capabilities: [] })
function authorization(policyVersion = 'policy-v1'): ContentDefinitionAuthorization {
  return { assert: async () => ({ policyVersion }) }
}
function effects(): OnDefinitionChange & { events: ContentDefinitionEvent[] } {
  const events: ContentDefinitionEvent[] = []
  return Object.assign((event: ContentDefinitionEvent) => { events.push(event); return [] }, { events })
}

async function seedDefinitions(fixture: Fixture, fx: OnDefinitionChange): Promise<void> {
  await createContentStatus(fixture.db, actor, { definition: statusDefinition('draft'), operationId: `${fixture.name}:create:draft` }, authorization(), fx)
  await createContentStatus(fixture.db, actor, { definition: statusDefinition('review'), operationId: `${fixture.name}:create:review` }, authorization(), fx)
  await createContentType(fixture.db, actor, { definition: typeDefinition(), operationId: `${fixture.name}:create:book` }, authorization(), fx)
}

async function seedEntries(db: ContentDefinitionExecutor): Promise<void> {
  const now = '2026-08-21T12:00:00.000Z'
  await db.execute(sql`INSERT INTO content_entries
    (id, slug, type, title, body, status, visibility, published_at, author, created_at, updated_at,
     parent_id, menu_order, template_key, excerpt, last_edited_by, type_definition_revision, status_definition_revision)
    VALUES
    (${'11111111-1111-4111-8111-111111111111'}, 'root-book', 'book', 'Root', '', 'review', 'public', NULL, 'author-a', ${now}, ${now}, NULL, 0, NULL, '', 'author-a', 1, 1),
    (${'22222222-2222-4222-8222-222222222222'}, 'child-book', 'book', 'Child', '', 'review', 'public', NULL, 'author-a', ${now}, ${now}, ${'11111111-1111-4111-8111-111111111111'}, 2, NULL, 'purge me', 'author-a', 1, 1)`)
}

function matchingBackups(): ContentBackupStore & { verified: number } {
  const store = {
    verified: 0,
    async verify(_tx: ContentDefinitionExecutor, backupId: string, scopeHash: string, corpusVersion: string, corpusHash: string, expectedCounts: Readonly<Record<string, number>>) {
      store.verified += 1
      return { id: backupId, scopeHash, corpusVersion, corpusHash, itemCounts: expectedCounts, byteCount: 128, immutable: true as const }
    },
    async read() { throw new Error('not used in purge test') },
  }
  return store
}

async function exercise(fixture: Fixture) {
  const fx = effects()
  await seedDefinitions(fixture, fx)

  await createContentType(fixture.db, actor, { definition: typeDefinition('shadow'), operationId: `${fixture.name}:create:shadow` }, authorization(), fx)
  const codeShadow = defineContentType(typeDefinition('shadow', { labels: labels('Code Shadow') }))
  const resolvedShadow = await resolveContentType(fixture.db, 'shadow', { codeTypes: [codeShadow] })
  expect(resolvedShadow.origin).toBe('code')
  expect(resolvedShadow.shadowedDbVersion).toBe(1)
  expect(resolvedShadow.labels.name).toBe('Code Shadows')

  await createContentStatus(fixture.db, actor, { definition: statusDefinition('custom'), operationId: `${fixture.name}:create:custom` }, authorization(), fx)
  const codeCustom = defineContentStatus(statusDefinition('custom', { label: 'Code Custom' }))
  const resolvedCustom = await resolveContentStatus(fixture.db, 'custom', { codeStatuses: [codeCustom] })
  expect(resolvedCustom.origin).toBe('code')
  expect(resolvedCustom.shadowedDbVersion).toBe(1)
  expect(resolvedCustom.label).toBe('Code Custom')

  await seedEntries(fixture.db)
  const strategies = [
    { kind: 'mapStatus', mappings: { review: 'draft' } },
    { kind: 'flattenHierarchy' },
    { kind: 'purgeFeatureData', features: ['excerpt'], backupId: 'backup-excerpt-1' },
  ] as const
  const impact = await previewContentTypeChange(fixture.db, actor, {
    key: 'book', expectedVersion: 1,
    patch: { hierarchical: false, statusKeys: ['draft'], supports: ['title', 'editor', 'pageAttributes'] },
    strategies,
  }, authorization())
  expect(impact.affectedCounts).toMatchObject({ entries: 2, 'status:review': 2, hierarchy: 1, 'feature:excerpt': 1 })
  expect(impact.incompatibilities).toEqual(expect.arrayContaining(['status:review', 'hierarchy', 'feature:excerpt']))

  const backups = matchingBackups()
  const changed = await applyContentTypeChange(fixture.db, actor, {
    impactToken: impact.token, operationId: `${fixture.name}:change:book`, strategies,
  }, authorization(), fx, { destructive: { backups } })
  expect(changed).toMatchObject({ key: 'book', version: 2, revision: 2, hierarchical: false, statusKeys: ['draft'] })
  expect(await fixture.db.execute(sql`SELECT DISTINCT type_definition_revision AS revision FROM content_entries WHERE type = 'book'`)).toEqual([{ revision: 2 }])
  expect(backups.verified).toBe(1)

  const rows = await fixture.db.execute<{ id: string; status: string; parentId: string | null; excerpt: string }>(sql`SELECT id, status, parent_id AS "parentId", excerpt FROM content_entries WHERE type = 'book' ORDER BY id`)
  expect(rows).toEqual([
    expect.objectContaining({ id: '11111111-1111-4111-8111-111111111111', status: 'draft', parentId: null, excerpt: '' }),
    expect.objectContaining({ id: '22222222-2222-4222-8222-222222222222', status: 'draft', parentId: null, excerpt: '' }),
  ])

  const replay = await applyContentTypeChange(fixture.db, actor, {
    impactToken: impact.token, operationId: `${fixture.name}:change:book`, strategies,
  }, authorization(), fx, { destructive: { backups } })
  expect(replay).toEqual(changed)
  expect(backups.verified).toBe(1)

  const driftImpact = await previewContentTypeChange(fixture.db, actor, {
    key: 'book', expectedVersion: 2, patch: { description: 'description after preview' }, strategies: [{ kind: 'reject' }],
  }, authorization())
  await fixture.db.execute(sql`UPDATE content_entries SET updated_at = ${'2026-08-21T12:01:00.000Z'} WHERE id = ${'22222222-2222-4222-8222-222222222222'}`)
  await expect(applyContentTypeChange(fixture.db, actor, {
    impactToken: driftImpact.token, operationId: `${fixture.name}:drifted`, strategies: [{ kind: 'reject' }],
  }, authorization(), fx)).rejects.toMatchObject({ code: 'stale-impact' })

  const statusImpact = await previewContentStatusChange(fixture.db, actor, {
    key: 'review', expectedVersion: 1, delete: true, strategy: { kind: 'reject' },
  }, authorization())
  expect(statusImpact.affectedCounts.entries).toBe(0)
  const deleted = await applyContentStatusChange(fixture.db, actor, {
    impactToken: statusImpact.token, operationId: `${fixture.name}:delete:review`, strategy: { kind: 'reject' },
  }, authorization(), fx)
  expect(deleted).toBeNull()
  await expect(resolveContentStatus(fixture.db, 'review')).rejects.toMatchObject({ code: 'definition-not-found' })

  const versionRows = await fixture.db.execute<{ definitionKind: string; definitionKey: string; revision: number | string }>(sql`SELECT definition_kind AS "definitionKind", definition_key AS "definitionKey", revision FROM content_definition_versions WHERE definition_key IN ('book','review') ORDER BY definition_kind, definition_key, revision`)
  const normalizedVersions = versionRows.map((row) => ({ ...row, revision: Number(row.revision) }))
  expect(normalizedVersions).toEqual(expect.arrayContaining([
    { definitionKind: 'type', definitionKey: 'book', revision: 1 },
    { definitionKind: 'type', definitionKey: 'book', revision: 2 },
    { definitionKind: 'status', definitionKey: 'review', revision: 1 },
    { definitionKind: 'status', definitionKey: 'review', revision: 2 },
  ]))
  expect(fx.events.filter((event) => event.kind === 'dbDefinitionChanged')).toHaveLength(2)

  return {
    rows: rows.map((row) => ({ ...row, parentId: row.parentId ?? null })),
    book: changed && { key: changed.key, version: changed.version, revision: changed.revision, hash: changed.canonicalHash },
    versions: normalizedVersions,
  }
}


async function exerciseCodeReconciliation(fixture: Fixture) {
  const fx = effects()
  await seedDefinitions(fixture, fx)
  await seedEntries(fixture.db)
  await createContentStatus(fixture.db, actor, { definition: statusDefinition('final_review'), operationId: `${fixture.name}:create:final-review` }, authorization(), fx)
  await fixture.db.execute(sql`UPDATE content_entries SET status = 'draft' WHERE slug = 'child-book'`)
  const nextBook = defineContentType(typeDefinition('book', {
    labels: labels('Code Book'),
    hierarchical: false,
    statusKeys: ['draft', 'final_review'],
    supports: ['title', 'editor', 'pageAttributes'],
  }))
  const nextDraft = defineContentStatus(statusDefinition('draft', { label: 'Code Draft' }))
  const nextReview = defineContentStatus(statusDefinition('review', { label: 'Code Review' }))
  const nextFinal = defineContentStatus(statusDefinition('final_review', { label: 'Code Final Review' }))
  const next = Object.freeze({
    version: 'deploy-2026-08-21.1',
    types: Object.freeze([nextBook]),
    statuses: Object.freeze([nextDraft, nextReview, nextFinal]),
  })
  const expectedCurrentVersion = await readContentCodeRegistryVersion(fixture.db, actor, authorization())
  expect(expectedCurrentVersion).toBe(await canonicalContentMigrationHash({ types: [], statuses: [] }))
  const typeStrategies = Object.freeze({
    book: Object.freeze([
      { kind: 'mapStatus', mappings: { review: 'draft' } },
      { kind: 'flattenHierarchy' },
      { kind: 'retainDormantFeatureData', features: ['excerpt'] },
    ] as const),
  })
  const statusStrategies = Object.freeze({
    review: { kind: 'map', targetStatusKey: 'draft' },
    draft: { kind: 'map', targetStatusKey: 'final_review' },
  } as const)
  const plan = await previewContentCodeReconciliation(fixture.db, actor, {
    expectedCurrentVersion,
    next,
    typeStrategies,
    statusStrategies,
  }, authorization())
  expect(plan.typeImpacts).toHaveLength(1)
  expect(plan.typeImpacts.find((impact) => impact.definitionKey === 'book')?.affectedCounts).toMatchObject({ entries: 2, 'status:review': 1, hierarchy: 1 })

  const result = await applyContentCodeReconciliation(fixture.db, actor, {
    planToken: plan.token,
    operationId: `${fixture.name}:reconcile:code`,
    next,
    typeStrategies,
    statusStrategies,
  }, authorization(), fx)
  expect(result.version).toBe(next.version)
  const resolvedBook = await resolveContentType(fixture.db, 'book')
  expect(resolvedBook).toMatchObject({ origin: 'code', labels: { name: 'Code Books' }, shadowedDbVersion: 1 })
  const resolvedDraft = await resolveContentStatus(fixture.db, 'draft')
  expect(resolvedDraft).toMatchObject({ origin: 'code', label: 'Code Draft', shadowedDbVersion: 1 })
  const rows = await fixture.db.execute<{ status: string; revision: number; parentId: string | null; excerpt: string }>(sql`SELECT status,
    status_definition_revision AS revision, parent_id AS "parentId", excerpt FROM content_entries WHERE type = 'book' ORDER BY id`)
  expect(rows).toMatchObject([
    { status: 'draft', revision: 2, parentId: null },
    { status: 'final_review', revision: 2, parentId: null },
  ])
  expect(rows.some((row) => row.excerpt === 'purge me')).toBe(true)
  const event = fx.events.find((item) => item.kind === 'codeRegistryReconciled')
  expect(event).toMatchObject({ kind: 'codeRegistryReconciled', toVersion: next.version })
  if (event?.kind === 'codeRegistryReconciled') {
    expect(event.affectedCounts['type:book:status:review']).toBe(1)
    expect(event.changedKeys).toEqual(expect.arrayContaining(['type:book', 'status:draft']))
  }

  const replay = await applyContentCodeReconciliation(fixture.db, actor, {
    planToken: plan.token,
    operationId: `${fixture.name}:reconcile:code`,
    next,
    typeStrategies,
    statusStrategies,
  }, authorization(), fx)
  expect(replay).toEqual(result)

  return {
    rows: rows.map((row) => ({ ...row, parentId: row.parentId ?? null })),
    book: { origin: resolvedBook.origin, version: resolvedBook.version, revision: resolvedBook.revision, shadowedDbVersion: resolvedBook.shadowedDbVersion },
    draft: { origin: resolvedDraft.origin, version: resolvedDraft.version, revision: resolvedDraft.revision, shadowedDbVersion: resolvedDraft.shadowedDbVersion },
  }
}


async function exerciseNativeCodeReconciliation() {
  const fixture = await d1Fixture()
  const { db } = fixture
  try {
    await seedDefinitions(fixture, effects())
    await seedEntries(db)
    await db.execute(sql`CREATE TABLE code_authority (scope TEXT PRIMARY KEY, allowed INTEGER NOT NULL)`)
    await db.execute(sql`INSERT INTO code_authority VALUES ('registry', 1), ('book', 1)`)
    await db.execute(sql`CREATE TABLE code_audit (id TEXT PRIMARY KEY, payload TEXT NOT NULL)`)
    await db.execute(sql`CREATE TABLE code_outbox (id TEXT PRIMARY KEY, payload TEXT NOT NULL)`)
    let failOutbox = false
    let reads = 0
    const metered: Pick<typeof db, 'execute' | 'prepare'> = {
      prepare: db.prepare,
      execute(query) {
        reads++
        return db.execute(query)
      },
    }
    const dependencies: DefinitionD1Dependencies = {
      authorization: { async assert(reader, _actor, _action, key) {
        const [authority] = await reader.execute<{ allowed: number }>(sql`SELECT allowed FROM code_authority WHERE scope = ${key ?? 'registry'}`)
        if (!authority?.allowed) throw new ContentDefinitionError('authorization-drift', 'deployment authority is unavailable')
        return { policyVersion: 'deployment-v1' }
      } },
      onChange: event => [
        sql`INSERT INTO code_audit VALUES (${event.id}, ${JSON.stringify(event)})`,
        failOutbox ? sql`SELECT json_extract('outbox failure', '
    async function currentVersion() {
      const read = await prepareReadContentCodeRegistryVersionD1(metered, actor, dependencies)
      await db.batch(read.items)
      return read.result
    }
    const initialVersion = await currentVersion()
    const initial = {
      next: {
        version: 'editorial-v1',
        types: [defineContentType(typeDefinition())],
        statuses: [defineContentStatus(statusDefinition('draft')), defineContentStatus(statusDefinition('review'))],
      },
      typeStrategies: {},
      statusStrategies: {},
    }
    const adopt = await preparePreviewContentCodeReconciliationD1(metered, actor, {
      ...initial, expectedCurrentVersion: initialVersion,
    }, dependencies)
    expect((await resolveContentType(db, 'book')).origin).toBe('db')
    await db.batch(adopt.items)
    const adopted = await prepareApplyContentCodeReconciliationD1(metered, actor, {
      ...initial, planToken: adopt.result.token, operationId: 'native-code:adopt',
    }, dependencies)
    await db.batch(adopted.items)
    expect(await resolveContentType(db, 'book')).toMatchObject({ origin: 'code', shadowedDbVersion: 1, revision: 2 })
    expect(await resolveContentStatus(db, 'review')).toMatchObject({ origin: 'code', shadowedDbVersion: 1, revision: 2 })

    const nextVersion = await currentVersion()
    const proposal = {
      next: {
        version: 'editorial-v2',
        types: [defineContentType(typeDefinition('book', {
          hierarchical: false, statusKeys: ['draft'], supports: ['title', 'editor', 'pageAttributes'],
        }))],
        statuses: [defineContentStatus(statusDefinition('draft', { label: 'Editorial Draft' }))],
      },
      typeStrategies: { book: [
        { kind: 'mapStatus', mappings: { review: 'draft' } },
        { kind: 'flattenHierarchy' },
        { kind: 'purgeFeatureData', features: ['excerpt'], backupId: 'editorial-backup' },
      ] },
      statusStrategies: { review: { kind: 'map', targetStatusKey: 'draft' } },
    } as const

    const draft = await preparePreviewContentCodeReconciliationD1(metered, actor, {
      ...proposal, expectedCurrentVersion: nextVersion,
    }, dependencies)
    expect(draft.result.typeImpacts).toEqual([
      expect.objectContaining({ affectedCounts: { entries: 2, 'status:review': 2, hierarchy: 1, 'feature:excerpt': 1 } }),
    ])
    expect(draft.result.statusImpacts).toContainEqual(expect.objectContaining({
      definitionKey: 'review', affectedCounts: { entries: 2 }, incompatibilities: ['status-in-use'],
    }))
    await db.batch(draft.items)
    const reread = await preparePreviewContentCodeReconciliationD1(metered, actor, {
      ...proposal, expectedCurrentVersion: nextVersion,
    }, dependencies)
    expect(reread.result).toEqual(draft.result)
    await db.batch(reread.items)

    const input = { ...proposal, planToken: draft.result.token, operationId: 'native-code:update' }
    const backups = matchingBackups()
    await expect(prepareApplyContentCodeReconciliationD1(metered, actor, input, dependencies))
      .rejects.toMatchObject({ code: 'backup-required' })
    await db.execute(sql`UPDATE code_authority SET allowed = 0 WHERE scope = 'book'`)
    await expect(prepareApplyContentCodeReconciliationD1(metered, actor, input, dependencies, { backups }))
      .rejects.toMatchObject({ code: 'authorization-drift' })
    await db.execute(sql`UPDATE code_authority SET allowed = 1 WHERE scope = 'book'`)

    reads = 0
    const stale = await prepareApplyContentCodeReconciliationD1(metered, actor, input, dependencies, { backups })
    expect(reads + stale.items.length).toBeLessThanOrEqual(50)
    const state = () => db.execute(sql`SELECT status, status_definition_revision AS revision, excerpt, parent_id AS parent
      FROM content_entries WHERE type = 'book' ORDER BY id`)
    const original = await state()
    await db.execute(sql`UPDATE content_entries SET status_definition_revision = 99 WHERE slug = 'child-book'`)
    await expect(db.batch(stale.items)).rejects.toThrow()
    await db.execute(sql`UPDATE content_entries SET status_definition_revision = 1 WHERE slug = 'child-book'`)
    expect(await state()).toEqual(original)

    failOutbox = true
    const failing = await prepareApplyContentCodeReconciliationD1(metered, actor, input, dependencies, { backups })
    await expect(db.batch(failing.items)).rejects.toThrow()
    failOutbox = false
    expect(await state()).toEqual(original)
    expect((await resolveContentStatus(db, 'review')).active).toBe(true)
    expect(await db.execute(sql`SELECT COUNT(*) AS count FROM code_audit`)).toEqual([{ count: 1 }])
    expect(await db.execute(sql`SELECT COUNT(*) AS count FROM content_lifecycle_journal WHERE operation_id = ${input.operationId}`))
      .toEqual([{ count: 0 }])

    const commit = await prepareApplyContentCodeReconciliationD1(metered, actor, input, dependencies, { backups })
    await db.batch(commit.items)
    expect(await state()).toEqual([
      { status: 'draft', revision: 3, excerpt: '', parent: null },
      { status: 'draft', revision: 3, excerpt: '', parent: null },
    ])
    expect(await resolveContentStatus(db, 'review')).toMatchObject({
      active: false, origin: 'code', shadowedDbVersion: 1, revision: 3,
    })
    expect(await db.execute(sql`SELECT origin, revision FROM content_definition_versions
      WHERE definition_kind = 'status' AND definition_key = 'review' ORDER BY revision`)).toEqual([
      { origin: 'db', revision: 1 }, { origin: 'code', revision: 2 }, { origin: 'code', revision: 3 },
    ])
    const audit = await db.execute<{ payload: string }>(sql`SELECT payload FROM code_audit WHERE json_extract(payload, '$.operationId') = ${input.operationId}`)
    expect(JSON.parse(audit[0]!.payload)).toMatchObject({
      impactToken: draft.result.token, nextCanonicalHash: draft.result.nextCanonicalHash,
      affectedCounts: { 'type:book:feature:excerpt': 1, 'status:review:entries': 2 }, backupIds: ['editorial-backup'],
    })

    const replay = await prepareApplyContentCodeReconciliationD1(metered, actor, input, dependencies, { backups })
    expect(replay.result).toEqual(commit.result)
    await db.execute(sql`UPDATE content_lifecycle_journal SET payload = payload || ' ' WHERE operation_id = ${input.operationId}`)
    await expect(db.batch(replay.items)).rejects.toThrow()
    await db.execute(sql`UPDATE code_authority SET allowed = 0 WHERE scope = 'book'`)
    await expect(prepareApplyContentCodeReconciliationD1(metered, actor, input, dependencies, { backups }))
      .rejects.toMatchObject({ code: 'authorization-drift' })
    expect(await db.execute(sql`SELECT COUNT(*) AS count FROM code_outbox`)).toEqual([{ count: 2 }])
  } finally {
    await fixture.close()
  }
}

function restorableBackups(payload: ContentBackupPayload): ContentBackupStore & {
  verified: number
  manifest?: ContentBackupManifest
} {
  const store: ContentBackupStore & { verified: number; manifest?: ContentBackupManifest } = {
    verified: 0,
    async verify(_tx, backupId, scopeHash, corpusVersion, corpusHash, expectedCounts) {
      store.verified += 1
      const manifest: ContentBackupManifest = {
        id: backupId,
        scopeHash,
        corpusVersion,
        corpusHash,
        itemCounts: Object.freeze({ ...expectedCounts }),
        byteCount: 256,
        immutable: true,
      }
      if (store.manifest && (
        store.manifest.id !== manifest.id
        || store.manifest.scopeHash !== manifest.scopeHash
        || store.manifest.corpusVersion !== manifest.corpusVersion
        || store.manifest.corpusHash !== manifest.corpusHash
      )) throw new Error('backup verification identity drifted')
      store.manifest = store.manifest ?? manifest
      return store.manifest
    },
    async read(_tx, manifest) {
      if (!store.manifest || manifest.id !== store.manifest.id) throw new Error('unexpected backup manifest')
      return { manifest: store.manifest, payload: payload as unknown as import('./schema.js').ContentSchemaValue }
    },
  }
  return store
}

async function exerciseRestore(fixture: Fixture) {
  const fx = effects()
  await seedDefinitions(fixture, fx)
  await seedEntries(fixture.db)
  const payload: ContentBackupPayload = Object.freeze({
    version: 1,
    entries: Object.freeze([
      Object.freeze({ id: '22222222-2222-4222-8222-222222222222', excerpt: 'purge me' }),
    ]),
    typeDefinitions: Object.freeze([
      Object.freeze({ key: 'book', definition: typeDefinition() }),
    ]),
  })
  const backups = restorableBackups(payload)
  const strategies = Object.freeze([
    { kind: 'purgeFeatureData' as const, features: Object.freeze(['excerpt'] as const), backupId: 'backup-restore-1' },
  ])
  const impact = await previewContentTypeChange(fixture.db, actor, {
    key: 'book',
    expectedVersion: 1,
    patch: { supports: ['title', 'editor', 'pageAttributes'] },
    strategies,
  }, authorization())
  expect(impact.affectedCounts['feature:excerpt']).toBe(1)
  const changed = await applyContentTypeChange(fixture.db, actor, {
    impactToken: impact.token,
    operationId: `${fixture.name}:purge:restore`,
    strategies,
  }, authorization(), fx, { destructive: { backups } })
  expect(changed).toMatchObject({ version: 2, revision: 2, supports: ['editor', 'pageAttributes', 'title'] })
  expect(backups.manifest).toBeDefined()
  const afterPurge = await fixture.db.execute<{ excerpt: string }>(sql`SELECT excerpt FROM content_entries WHERE id = ${'22222222-2222-4222-8222-222222222222'}`)
  expect(afterPurge[0]?.excerpt).toBe('')

  const destinationCorpusHash = await contentBackupDestinationHash(fixture.db, payload)
  const restored = await restoreContentBackup(fixture.db, actor, {
    manifest: backups.manifest!,
    destinationCorpusHash,
    operationId: `${fixture.name}:restore:backup`,
  }, authorization(), fx, { backups })
  expect(restored).toMatchObject({
    manifestId: 'backup-restore-1',
    destinationCorpusHash,
    restoredCounts: { entries: 1, typeDefinitions: 1 },
  })
  const restoredBook = await resolveContentType(fixture.db, 'book')
  expect(restoredBook).toMatchObject({ version: 3, revision: 3, supports: ['editor', 'excerpt', 'pageAttributes', 'title'] })
  const restoredRows = await fixture.db.execute<{ id: string; excerpt: string; revision: number | string }>(sql`SELECT id, excerpt, type_definition_revision AS revision FROM content_entries WHERE type = 'book' ORDER BY id`)
  expect(restoredRows.map((row) => ({ id: row.id, excerpt: row.excerpt, revision: Number(row.revision) }))).toEqual([
    { id: '11111111-1111-4111-8111-111111111111', excerpt: '', revision: 3 },
    { id: '22222222-2222-4222-8222-222222222222', excerpt: 'purge me', revision: 3 },
  ])
  expect(backups.verified).toBe(2)

  const replay = await restoreContentBackup(fixture.db, actor, {
    manifest: backups.manifest!,
    destinationCorpusHash,
    operationId: `${fixture.name}:restore:backup`,
  }, authorization(), fx, { backups })
  expect(replay).toEqual(restored)
  expect(backups.verified).toBe(2)
  expect((await resolveContentType(fixture.db, 'book')).revision).toBe(3)

  return {
    restoredCounts: restored.restoredCounts,
    book: { version: restoredBook.version, revision: restoredBook.revision, hash: restoredBook.canonicalHash },
    rows: restoredRows.map((row) => ({ id: row.id, excerpt: row.excerpt, revision: Number(row.revision) })),
  }
}

async function exerciseRevocation(fixture: Fixture) {
  const fx = effects()
  await seedDefinitions(fixture, fx)
  await seedEntries(fixture.db)
  const impact = await previewContentTypeChange(fixture.db, actor, {
    key: 'book', expectedVersion: 1, patch: { description: 'authorized preview' }, strategies: [{ kind: 'reject' }],
  }, authorization())
  let queries = 0
  const guarded: ContentDefinitionExecutor = {
    execute: <Row extends Record<string, unknown> = Record<string, unknown>>(query: import('drizzle-orm').SQLWrapper) => {
      queries += 1
      return fixture.db.execute<Row>(query)
    },
  }
  const revoked: ContentDefinitionAuthorization = {
    assert: async () => { throw new ContentDefinitionError('definition-conflict', 'revoked') },
  }
  await expect(applyContentTypeChange(guarded, actor, {
    impactToken: impact.token,
    operationId: `${fixture.name}:revoked`,
    strategies: [{ kind: 'reject' }],
  }, revoked, fx)).rejects.toMatchObject({ detail: 'revoked' })
  expect(queries).toBe(0)
  const current = await resolveContentType(fixture.db, 'book')
  expect(current).toMatchObject({ version: 1, revision: 1 })
  return { version: current.version, revision: current.revision, queries }
}

describe('content definition lifecycle', () => {
  it('commits native D1 code reconciliation with guarded authority, replay, immutable history, and effects', exerciseNativeCodeReconciliation, 90_000)
  it('binds native code type moves to an unchanged target and reauthorizes that target on replay', async () => {
    const fixture = await d1Fixture()
    const { db } = fixture
    try {
      const allowed = new Set(['book', 'library'])
      const deps: DefinitionD1Dependencies = {
        authorization: { async assert(_reader, _actor, _action, key) {
          if (key && !allowed.has(key)) throw new ContentDefinitionError('authorization-drift', 'unavailable')
          return { policyVersion: 'p1' }
        } },
      }
      const source = defineContentType(typeDefinition())
      const target = defineContentType(typeDefinition('library'))
      const initial = { version: 'move-initial', types: [source, target],
        statuses: [defineContentStatus(statusDefinition('draft')), defineContentStatus(statusDefinition('review'))] }
      async function currentVersion() {
        const value = await prepareReadContentCodeRegistryVersionD1(db, actor, deps)
        await db.batch(value.items)
        return value.result
      }
      const setup = { next: initial, typeStrategies: {}, statusStrategies: {} }
      const before = await preparePreviewContentCodeReconciliationD1(db, actor,
        { ...setup, expectedCurrentVersion: await currentVersion() }, deps)
      await db.batch(before.items)
      const created = await prepareApplyContentCodeReconciliationD1(db, actor,
        { ...setup, planToken: before.result.token, operationId: 'code-move-setup' }, deps)
      await db.batch(created.items)
      await seedEntries(db)
      const move = { next: { ...initial, version: 'move-reviewed', types: [target] },
        typeStrategies: { book: [{ kind: 'reassignType', targetTypeKey: 'library' }] as const }, statusStrategies: {} }
      const expectedCurrentVersion = await currentVersion()
      await expect(preparePreviewContentCodeReconciliationD1(db, actor,
        { ...move, expectedCurrentVersion, next: { ...move.next, types: [{ ...target, description: 'A changed target' }] } }, deps))
        .rejects.toMatchObject({ code: 'strategy-conflict' })
      const preview = await preparePreviewContentCodeReconciliationD1(db, actor, { ...move, expectedCurrentVersion }, deps)
      await db.batch(preview.items)
      const request = { ...move, planToken: preview.result.token, operationId: 'code-move-apply' }
      const apply = await prepareApplyContentCodeReconciliationD1(db, actor, request, deps)
      await db.batch(apply.items)
      expect(await db.execute(sql`SELECT DISTINCT type, type_definition_revision AS revision FROM content_entries`))
        .toEqual([{ type: 'library', revision: 1 }])
      expect(await resolveContentType(db, 'book')).toMatchObject({ active: false, revision: 2 })
      allowed.delete('library')
      await expect(prepareApplyContentCodeReconciliationD1(db, actor, request, deps)).rejects.toMatchObject({ code: 'authorization-drift' })
    } finally {
      await fixture.close()
    }
  }, 90_000)
  it('validates the prospective ancestry in a PostgreSQL restore transaction', exercisePostgresRestoreAncestry, 90_000)

  it('keeps authorization ahead of registry lookup on a denied creation or status change', async () => {
    let queried = false
    const db: ContentDefinitionExecutor = { execute: async () => { queried = true; return [] } }
    const denied: ContentDefinitionAuthorization = { assert: async () => { throw new ContentDefinitionError('definition-conflict', 'denied') } }
    await expect(createContentType(db, actor, { definition: typeDefinition(), operationId: 'denied' }, denied, effects()))
      .rejects.toMatchObject({ detail: 'denied' })
    await expect(applyContentStatusChange(db, actor, { impactToken: 'a'.repeat(64), operationId: 'denied', strategy: { kind: 'reject' } }, denied, effects()))
      .rejects.toMatchObject({ detail: 'denied' })
    expect(queried).toBe(false)
  })

  it('restores a verified destructive backup under new immutable revisions on D1/Postgres', async () => {
    const d1 = await d1Fixture()
    const pg = await pgFixture()
    try {
      const [d1Result, pgResult] = await Promise.all([exerciseRestore(d1), exerciseRestore(pg)])
      expect(pgResult).toEqual(d1Result)
    } finally {
      await pg.close()
      await d1.close()
    }
  }, 90_000)

  it('rejects revoked apply before impact or receipt lookup on D1/Postgres', async () => {
    const d1 = await d1Fixture()
    const pg = await pgFixture()
    try {
      const [d1Result, pgResult] = await Promise.all([exerciseRevocation(d1), exerciseRevocation(pg)])
      expect(pgResult).toEqual(d1Result)
    } finally {
      await pg.close()
      await d1.close()
    }
  }, 90_000)

  it('routes DB-to-code collisions and narrowing through corpus-bound reconciliation on D1/Postgres', async () => {
    const d1 = await d1Fixture()
    const pg = await pgFixture()
    try {
      const [d1Result, pgResult] = await Promise.all([
        exerciseCodeReconciliation(d1),
        pg.transaction(db => exerciseCodeReconciliation({ ...pg, db })),
      ])
      expect(pgResult).toEqual(d1Result)
    } finally {
      await pg.close()
      await d1.close()
    }
  }, 90_000)

  it('proves registry collisions, impact-bound destructive changes, replay, drift rejection, and immutable revisions on D1/Postgres', async () => {
    const d1 = await d1Fixture()
    const pg = await pgFixture()
    try {
      const [d1Result, pgResult] = await Promise.all([exercise(d1), exercise(pg)])
      expect(pgResult).toEqual(d1Result)
    } finally {
      await pg.close()
      await d1.close()
    }
  }, 90_000)
})
)` : sql`INSERT INTO code_outbox VALUES (${event.id}, ${JSON.stringify(event)})`,
      ],
    }

    async function currentVersion() {
      const read = await prepareReadContentCodeRegistryVersionD1(metered, actor, dependencies)
      await db.batch(read.items)
      return read.result
    }
    const initialVersion = await currentVersion()
    const initial = {
      next: {
        version: 'editorial-v1',
        types: [defineContentType(typeDefinition())],
        statuses: [defineContentStatus(statusDefinition('draft')), defineContentStatus(statusDefinition('review'))],
      },
      typeStrategies: {},
      statusStrategies: {},
    }
    const adopt = await preparePreviewContentCodeReconciliationD1(metered, actor, {
      ...initial, expectedCurrentVersion: initialVersion,
    }, dependencies)
    expect((await resolveContentType(db, 'book')).origin).toBe('db')
    await db.batch(adopt.items)
    const adopted = await prepareApplyContentCodeReconciliationD1(metered, actor, {
      ...initial, planToken: adopt.result.token, operationId: 'native-code:adopt',
    }, dependencies)
    await db.batch(adopted.items)
    expect(await resolveContentType(db, 'book')).toMatchObject({ origin: 'code', shadowedDbVersion: 1, revision: 2 })
    expect(await resolveContentStatus(db, 'review')).toMatchObject({ origin: 'code', shadowedDbVersion: 1, revision: 2 })

    const nextVersion = await currentVersion()
    const proposal = {
      next: {
        version: 'editorial-v2',
        types: [defineContentType(typeDefinition('book', {
          hierarchical: false, statusKeys: ['draft'], supports: ['title', 'editor', 'pageAttributes'],
        }))],
        statuses: [defineContentStatus(statusDefinition('draft', { label: 'Editorial Draft' }))],
      },
      typeStrategies: { book: [
        { kind: 'mapStatus', mappings: { review: 'draft' } },
        { kind: 'flattenHierarchy' },
        { kind: 'purgeFeatureData', features: ['excerpt'], backupId: 'editorial-backup' },
      ] },
      statusStrategies: { review: { kind: 'map', targetStatusKey: 'draft' } },
    } as const

    const draft = await preparePreviewContentCodeReconciliationD1(metered, actor, {
      ...proposal, expectedCurrentVersion: nextVersion,
    }, dependencies)
    expect(draft.result.typeImpacts).toEqual([
      expect.objectContaining({ affectedCounts: { entries: 2, 'status:review': 2, hierarchy: 1, 'feature:excerpt': 1 } }),
    ])
    expect(draft.result.statusImpacts).toContainEqual(expect.objectContaining({
      definitionKey: 'review', affectedCounts: { entries: 2 }, incompatibilities: ['status-in-use'],
    }))
    await db.batch(draft.items)
    const reread = await preparePreviewContentCodeReconciliationD1(metered, actor, {
      ...proposal, expectedCurrentVersion: nextVersion,
    }, dependencies)
    expect(reread.result).toEqual(draft.result)
    await db.batch(reread.items)

    const input = { ...proposal, planToken: draft.result.token, operationId: 'native-code:update' }
    const backups = matchingBackups()
    await expect(prepareApplyContentCodeReconciliationD1(metered, actor, input, dependencies))
      .rejects.toMatchObject({ code: 'backup-required' })
    await db.execute(sql`UPDATE code_authority SET allowed = 0 WHERE scope = 'book'`)
    await expect(prepareApplyContentCodeReconciliationD1(metered, actor, input, dependencies, { backups }))
      .rejects.toMatchObject({ code: 'authorization-drift' })
    await db.execute(sql`UPDATE code_authority SET allowed = 1 WHERE scope = 'book'`)

    reads = 0
    const stale = await prepareApplyContentCodeReconciliationD1(metered, actor, input, dependencies, { backups })
    expect(reads + stale.items.length).toBeLessThanOrEqual(50)
    const state = () => db.execute(sql`SELECT status, status_definition_revision AS revision, excerpt, parent_id AS parent
      FROM content_entries WHERE type = 'book' ORDER BY id`)
    const original = await state()
    await db.execute(sql`UPDATE content_entries SET status_definition_revision = 99 WHERE slug = 'child-book'`)
    await expect(db.batch(stale.items)).rejects.toThrow()
    await db.execute(sql`UPDATE content_entries SET status_definition_revision = 1 WHERE slug = 'child-book'`)
    expect(await state()).toEqual(original)

    failOutbox = true
    const failing = await prepareApplyContentCodeReconciliationD1(metered, actor, input, dependencies, { backups })
    await expect(db.batch(failing.items)).rejects.toThrow()
    failOutbox = false
    expect(await state()).toEqual(original)
    expect((await resolveContentStatus(db, 'review')).active).toBe(true)
    expect(await db.execute(sql`SELECT COUNT(*) AS count FROM code_audit`)).toEqual([{ count: 1 }])
    expect(await db.execute(sql`SELECT COUNT(*) AS count FROM content_lifecycle_journal WHERE operation_id = ${input.operationId}`))
      .toEqual([{ count: 0 }])

    const commit = await prepareApplyContentCodeReconciliationD1(metered, actor, input, dependencies, { backups })
    await db.batch(commit.items)
    expect(await state()).toEqual([
      { status: 'draft', revision: 3, excerpt: '', parent: null },
      { status: 'draft', revision: 3, excerpt: '', parent: null },
    ])
    expect(await resolveContentStatus(db, 'review')).toMatchObject({
      active: false, origin: 'code', shadowedDbVersion: 1, revision: 3,
    })
    expect(await db.execute(sql`SELECT origin, revision FROM content_definition_versions
      WHERE definition_kind = 'status' AND definition_key = 'review' ORDER BY revision`)).toEqual([
      { origin: 'db', revision: 1 }, { origin: 'code', revision: 2 }, { origin: 'code', revision: 3 },
    ])
    const audit = await db.execute<{ payload: string }>(sql`SELECT payload FROM code_audit WHERE json_extract(payload, '$.operationId') = ${input.operationId}`)
    expect(JSON.parse(audit[0]!.payload)).toMatchObject({
      impactToken: draft.result.token, nextCanonicalHash: draft.result.nextCanonicalHash,
      affectedCounts: { 'type:book:feature:excerpt': 1, 'status:review:entries': 2 }, backupIds: ['editorial-backup'],
    })

    const replay = await prepareApplyContentCodeReconciliationD1(metered, actor, input, dependencies, { backups })
    expect(replay.result).toEqual(commit.result)
    await db.execute(sql`UPDATE content_lifecycle_journal SET payload = payload || ' ' WHERE operation_id = ${input.operationId}`)
    await expect(db.batch(replay.items)).rejects.toThrow()
    await db.execute(sql`UPDATE code_authority SET allowed = 0 WHERE scope = 'book'`)
    await expect(prepareApplyContentCodeReconciliationD1(metered, actor, input, dependencies, { backups }))
      .rejects.toMatchObject({ code: 'authorization-drift' })
    expect(await db.execute(sql`SELECT COUNT(*) AS count FROM code_outbox`)).toEqual([{ count: 2 }])
  } finally {
    await fixture.close()
  }
}

function restorableBackups(payload: ContentBackupPayload): ContentBackupStore & {
  verified: number
  manifest?: ContentBackupManifest
} {
  const store: ContentBackupStore & { verified: number; manifest?: ContentBackupManifest } = {
    verified: 0,
    async verify(_tx, backupId, scopeHash, corpusVersion, corpusHash, expectedCounts) {
      store.verified += 1
      const manifest: ContentBackupManifest = {
        id: backupId,
        scopeHash,
        corpusVersion,
        corpusHash,
        itemCounts: Object.freeze({ ...expectedCounts }),
        byteCount: 256,
        immutable: true,
      }
      if (store.manifest && (
        store.manifest.id !== manifest.id
        || store.manifest.scopeHash !== manifest.scopeHash
        || store.manifest.corpusVersion !== manifest.corpusVersion
        || store.manifest.corpusHash !== manifest.corpusHash
      )) throw new Error('backup verification identity drifted')
      store.manifest = store.manifest ?? manifest
      return store.manifest
    },
    async read(_tx, manifest) {
      if (!store.manifest || manifest.id !== store.manifest.id) throw new Error('unexpected backup manifest')
      return { manifest: store.manifest, payload: payload as unknown as import('./schema.js').ContentSchemaValue }
    },
  }
  return store
}

async function exerciseRestore(fixture: Fixture) {
  const fx = effects()
  await seedDefinitions(fixture, fx)
  await seedEntries(fixture.db)
  const payload: ContentBackupPayload = Object.freeze({
    version: 1,
    entries: Object.freeze([
      Object.freeze({ id: '22222222-2222-4222-8222-222222222222', excerpt: 'purge me' }),
    ]),
    typeDefinitions: Object.freeze([
      Object.freeze({ key: 'book', definition: typeDefinition() }),
    ]),
  })
  const backups = restorableBackups(payload)
  const strategies = Object.freeze([
    { kind: 'purgeFeatureData' as const, features: Object.freeze(['excerpt'] as const), backupId: 'backup-restore-1' },
  ])
  const impact = await previewContentTypeChange(fixture.db, actor, {
    key: 'book',
    expectedVersion: 1,
    patch: { supports: ['title', 'editor', 'pageAttributes'] },
    strategies,
  }, authorization())
  expect(impact.affectedCounts['feature:excerpt']).toBe(1)
  const changed = await applyContentTypeChange(fixture.db, actor, {
    impactToken: impact.token,
    operationId: `${fixture.name}:purge:restore`,
    strategies,
  }, authorization(), fx, { destructive: { backups } })
  expect(changed).toMatchObject({ version: 2, revision: 2, supports: ['editor', 'pageAttributes', 'title'] })
  expect(backups.manifest).toBeDefined()
  const afterPurge = await fixture.db.execute<{ excerpt: string }>(sql`SELECT excerpt FROM content_entries WHERE id = ${'22222222-2222-4222-8222-222222222222'}`)
  expect(afterPurge[0]?.excerpt).toBe('')

  const destinationCorpusHash = await contentBackupDestinationHash(fixture.db, payload)
  const restored = await restoreContentBackup(fixture.db, actor, {
    manifest: backups.manifest!,
    destinationCorpusHash,
    operationId: `${fixture.name}:restore:backup`,
  }, authorization(), fx, { backups })
  expect(restored).toMatchObject({
    manifestId: 'backup-restore-1',
    destinationCorpusHash,
    restoredCounts: { entries: 1, typeDefinitions: 1 },
  })
  const restoredBook = await resolveContentType(fixture.db, 'book')
  expect(restoredBook).toMatchObject({ version: 3, revision: 3, supports: ['editor', 'excerpt', 'pageAttributes', 'title'] })
  const restoredRows = await fixture.db.execute<{ id: string; excerpt: string; revision: number | string }>(sql`SELECT id, excerpt, type_definition_revision AS revision FROM content_entries WHERE type = 'book' ORDER BY id`)
  expect(restoredRows.map((row) => ({ id: row.id, excerpt: row.excerpt, revision: Number(row.revision) }))).toEqual([
    { id: '11111111-1111-4111-8111-111111111111', excerpt: '', revision: 3 },
    { id: '22222222-2222-4222-8222-222222222222', excerpt: 'purge me', revision: 3 },
  ])
  expect(backups.verified).toBe(2)

  const replay = await restoreContentBackup(fixture.db, actor, {
    manifest: backups.manifest!,
    destinationCorpusHash,
    operationId: `${fixture.name}:restore:backup`,
  }, authorization(), fx, { backups })
  expect(replay).toEqual(restored)
  expect(backups.verified).toBe(2)
  expect((await resolveContentType(fixture.db, 'book')).revision).toBe(3)

  return {
    restoredCounts: restored.restoredCounts,
    book: { version: restoredBook.version, revision: restoredBook.revision, hash: restoredBook.canonicalHash },
    rows: restoredRows.map((row) => ({ id: row.id, excerpt: row.excerpt, revision: Number(row.revision) })),
  }
}

async function exerciseRevocation(fixture: Fixture) {
  const fx = effects()
  await seedDefinitions(fixture, fx)
  await seedEntries(fixture.db)
  const impact = await previewContentTypeChange(fixture.db, actor, {
    key: 'book', expectedVersion: 1, patch: { description: 'authorized preview' }, strategies: [{ kind: 'reject' }],
  }, authorization())
  let queries = 0
  const guarded: ContentDefinitionExecutor = {
    execute: <Row extends Record<string, unknown> = Record<string, unknown>>(query: import('drizzle-orm').SQLWrapper) => {
      queries += 1
      return fixture.db.execute<Row>(query)
    },
  }
  const revoked: ContentDefinitionAuthorization = {
    assert: async () => { throw new ContentDefinitionError('definition-conflict', 'revoked') },
  }
  await expect(applyContentTypeChange(guarded, actor, {
    impactToken: impact.token,
    operationId: `${fixture.name}:revoked`,
    strategies: [{ kind: 'reject' }],
  }, revoked, fx)).rejects.toMatchObject({ detail: 'revoked' })
  expect(queries).toBe(0)
  const current = await resolveContentType(fixture.db, 'book')
  expect(current).toMatchObject({ version: 1, revision: 1 })
  return { version: current.version, revision: current.revision, queries }
}

describe('content definition lifecycle', () => {
  it('commits native D1 code reconciliation with guarded authority, replay, immutable history, and effects', exerciseNativeCodeReconciliation, 90_000)
  it('binds native code type moves to an unchanged target and reauthorizes that target on replay', async () => {
    const fixture = await d1Fixture()
    const { db } = fixture
    try {
      const allowed = new Set(['book', 'library'])
      const deps: ContentCodeReconciliationD1Dependencies = {
        async authorize(reader, _principal, key) {
          if (key && !allowed.has(key)) throw new ContentDefinitionError('authorization-drift', 'unavailable')
          return { policyVersion: 'p1', items: [reader.prepare(sql`SELECT 1 AS ok`)] }
        },
        prepareAudit: reader => reader.prepare(sql`SELECT 1 AS audited`),
        prepareOutbox: reader => reader.prepare(sql`SELECT 1 AS enqueued`),
      }
      const source = defineContentType(typeDefinition())
      const target = defineContentType(typeDefinition('library'))
      const initial = { version: 'move-initial', types: [source, target],
        statuses: [defineContentStatus(statusDefinition('draft')), defineContentStatus(statusDefinition('review'))] }
      async function currentVersion() {
        const value = await prepareReadContentCodeRegistryVersionD1(db, actor, deps)
        await db.batch(value.items)
        return value.result
      }
      const setup = { next: initial, typeStrategies: {}, statusStrategies: {} }
      const before = await preparePreviewContentCodeReconciliationD1(db, actor,
        { ...setup, expectedCurrentVersion: await currentVersion() }, deps)
      await db.batch(before.items)
      const created = await prepareApplyContentCodeReconciliationD1(db, actor,
        { ...setup, planToken: before.result.token, operationId: 'code-move-setup' }, deps)
      await db.batch(created.items)
      await seedEntries(db)
      const move = { next: { ...initial, version: 'move-reviewed', types: [target] },
        typeStrategies: { book: [{ kind: 'reassignType', targetTypeKey: 'library' }] as const }, statusStrategies: {} }
      const expectedCurrentVersion = await currentVersion()
      await expect(preparePreviewContentCodeReconciliationD1(db, actor,
        { ...move, expectedCurrentVersion, next: { ...move.next, types: [{ ...target, description: 'A changed target' }] } }, deps))
        .rejects.toMatchObject({ code: 'strategy-conflict' })
      const preview = await preparePreviewContentCodeReconciliationD1(db, actor, { ...move, expectedCurrentVersion }, deps)
      await db.batch(preview.items)
      const request = { ...move, planToken: preview.result.token, operationId: 'code-move-apply' }
      const apply = await prepareApplyContentCodeReconciliationD1(db, actor, request, deps)
      await db.batch(apply.items)
      expect(await db.execute(sql`SELECT DISTINCT type, type_definition_revision AS revision FROM content_entries`))
        .toEqual([{ type: 'library', revision: 1 }])
      expect(await resolveContentType(db, 'book')).toMatchObject({ active: false, revision: 2 })
      allowed.delete('library')
      await expect(prepareApplyContentCodeReconciliationD1(db, actor, request, deps)).rejects.toMatchObject({ code: 'authorization-drift' })
    } finally {
      await fixture.close()
    }
  }, 90_000)
  it('validates the prospective ancestry in a PostgreSQL restore transaction', exercisePostgresRestoreAncestry, 90_000)

  it('keeps authorization ahead of registry lookup on a denied creation or status change', async () => {
    let queried = false
    const db: ContentDefinitionExecutor = { execute: async () => { queried = true; return [] } }
    const denied: ContentDefinitionAuthorization = { assert: async () => { throw new ContentDefinitionError('definition-conflict', 'denied') } }
    await expect(createContentType(db, actor, { definition: typeDefinition(), operationId: 'denied' }, denied, effects()))
      .rejects.toMatchObject({ detail: 'denied' })
    await expect(applyContentStatusChange(db, actor, { impactToken: 'a'.repeat(64), operationId: 'denied', strategy: { kind: 'reject' } }, denied, effects()))
      .rejects.toMatchObject({ detail: 'denied' })
    expect(queried).toBe(false)
  })

  it('restores a verified destructive backup under new immutable revisions on D1/Postgres', async () => {
    const d1 = await d1Fixture()
    const pg = await pgFixture()
    try {
      const [d1Result, pgResult] = await Promise.all([exerciseRestore(d1), exerciseRestore(pg)])
      expect(pgResult).toEqual(d1Result)
    } finally {
      await pg.close()
      await d1.close()
    }
  }, 90_000)

  it('rejects revoked apply before impact or receipt lookup on D1/Postgres', async () => {
    const d1 = await d1Fixture()
    const pg = await pgFixture()
    try {
      const [d1Result, pgResult] = await Promise.all([exerciseRevocation(d1), exerciseRevocation(pg)])
      expect(pgResult).toEqual(d1Result)
    } finally {
      await pg.close()
      await d1.close()
    }
  }, 90_000)

  it('routes DB-to-code collisions and narrowing through corpus-bound reconciliation on D1/Postgres', async () => {
    const d1 = await d1Fixture()
    const pg = await pgFixture()
    try {
      const [d1Result, pgResult] = await Promise.all([
        exerciseCodeReconciliation(d1),
        pg.transaction(db => exerciseCodeReconciliation({ ...pg, db })),
      ])
      expect(pgResult).toEqual(d1Result)
    } finally {
      await pg.close()
      await d1.close()
    }
  }, 90_000)

  it('proves registry collisions, impact-bound destructive changes, replay, drift rejection, and immutable revisions on D1/Postgres', async () => {
    const d1 = await d1Fixture()
    const pg = await pgFixture()
    try {
      const [d1Result, pgResult] = await Promise.all([exercise(d1), exercise(pg)])
      expect(pgResult).toEqual(d1Result)
    } finally {
      await pg.close()
      await d1.close()
    }
  }, 90_000)
})
