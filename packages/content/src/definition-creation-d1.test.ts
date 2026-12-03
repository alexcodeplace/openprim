import { createD1Client, isD1BatchError } from '@openprim/db/sqlite/d1'
import { sql } from 'drizzle-orm'
import { Miniflare } from 'miniflare'
import { afterEach, describe, expect, it } from 'vitest'
import {
  applyContentTypeChange,
  canonicalContentMigrationHash,
  contentBackupDestinationHash,
  ContentDefinitionError,
  createContentType,
  defineContentStatus,
  defineContentType,
  prepareApplyContentStatusChangeD1,
  prepareApplyContentTypeChangeD1,
  prepareCreateContentStatusD1,
  prepareCreateContentTypeD1,
  preparePreviewContentStatusChangeD1,
  preparePreviewContentBackupRestoreD1,
  preparePreviewContentTypeChangeD1,
  prepareRestoreContentBackupD1,
  previewContentTypeChange,
  resolveContentStatus,
  resolveContentType,
  type ContentDefinitionD1CreationDependencies,
  type ContentBackupManifest,
  type ContentBackupStore,
  type ContentBackupPayload,
  type ContentSchemaValue,
  type ContentStatusD1Dependencies,
  type ContentStatusDefinition,
  type ContentTypeD1Dependencies,
  type ContentTypeReassignmentCompatibility,
} from './index.js'
import { admin, bookType, lifecycleFixture } from './lifecycle.test-helpers.js'
import { contentModelForwardMigrationSql } from './migrations/content-model.js'

const status: ContentStatusDefinition = {
  key: 'review', label: '  Review  ', published: false, internal: false, excludeFromSearch: true,
  publiclyQueryable: false, showInAdminAll: true, showInAdminStatusFilter: true,
  dateLabel: 'lastModified', transitionInput: 'none',
}
const workers: Miniflare[] = []
afterEach(async () => { await Promise.all(workers.splice(0).map(worker => worker.dispose())) })

async function fixture() {
  const worker = new Miniflare({
    modules: true, d1Databases: ['DB'],
    script: 'export default { fetch() { return new Response(null); } }',
  })
  workers.push(worker)
  const db = createD1Client(await worker.getD1Database('DB'))
  const foundation = [
    `CREATE TABLE content_entries (id TEXT PRIMARY KEY, slug TEXT NOT NULL, type TEXT NOT NULL, title TEXT NOT NULL,
      body TEXT NOT NULL, status TEXT NOT NULL, visibility TEXT NOT NULL, published_at TEXT, author TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
    'CREATE TABLE authority (id TEXT PRIMARY KEY, policy TEXT NOT NULL)',
    'CREATE TABLE audit (id TEXT PRIMARY KEY, event TEXT NOT NULL)',
    'CREATE TABLE outbox (id TEXT PRIMARY KEY, event TEXT NOT NULL)',
    'CREATE TABLE content_terms (id TEXT PRIMARY KEY, taxonomy TEXT NOT NULL)',
    'CREATE TABLE content_entry_terms (entry_id TEXT NOT NULL, term_id TEXT NOT NULL, PRIMARY KEY (entry_id, term_id))',
    "INSERT INTO authority VALUES ('admin', 'p1')",
  ]
  for (const statement of [...foundation, ...contentModelForwardMigrationSql('d1')]) await db.execute(sql.raw(statement))
  return db
}

const deps: ContentDefinitionD1CreationDependencies = {
  async authorize(db, principal, action, key) {
    expect(['createStatus:review', 'createType:book', 'createType:library']).toContain(`${action}:${key}`)
    const [grant] = await db.execute<{ policy: string }>(sql`SELECT policy FROM authority WHERE id = ${principal.id}`)
    if (!grant) throw new ContentDefinitionError('authorization-drift', 'unavailable')
    return { policyVersion: grant.policy, items: [db.prepare(sql`
      SELECT CASE WHEN EXISTS (SELECT 1 FROM authority WHERE id = ${principal.id} AND policy = ${grant.policy})
        THEN 1 ELSE json_extract('not-json', '$') END`)] }
  },
  prepareAudit: (db, event) => db.prepare(sql`INSERT INTO audit VALUES (${event.id}, ${JSON.stringify(event)})`),
  prepareOutbox: (db, event) => db.prepare(sql`INSERT INTO outbox VALUES (${event.id}, ${JSON.stringify(event)})`),
}

describe('native D1 definition creation', () => {
  it('commits the canonical type and status results, immutable history, and both effects once', async () => {
    const db = await fixture()
    const typeInput = { definition: { ...bookType(), active: false }, operationId: 'create-type' }
    const statusInput = { definition: status, operationId: 'create-status' }
    const [type, workflow] = await Promise.all([
      prepareCreateContentTypeD1(db, admin, typeInput, deps),
      prepareCreateContentStatusD1(db, admin, statusInput, deps),
    ])
    expect(await db.execute(sql`SELECT operation_id FROM content_lifecycle_journal`)).toEqual([])
    await db.batch(type.items)
    await db.batch(workflow.items)
    expect(await resolveContentType(db, 'book')).toEqual(type.result)
    expect(await resolveContentStatus(db, 'review')).toEqual(workflow.result)
    expect(type.result).toMatchObject({ origin: 'db', active: true, version: 1, revision: 1 })
    expect(workflow.result).toMatchObject({ origin: 'db', active: true, version: 1, revision: 1, label: 'Review' })
    expect(await db.execute(sql`SELECT definition_kind AS kind, revision FROM content_definition_versions ORDER BY kind`))
      .toEqual([{ kind: 'status', revision: 1 }, { kind: 'type', revision: 1 }])

    const typeReplay = await prepareCreateContentTypeD1(db, admin, typeInput, deps)
    const statusReplay = await prepareCreateContentStatusD1(db, admin, { ...statusInput, definition: { ...status, label: 'Review' } }, deps)
    await db.batch(typeReplay.items)
    await db.batch(statusReplay.items)
    expect(typeReplay.result).toEqual(type.result)
    expect(statusReplay.result).toEqual(workflow.result)
    const audit = await db.execute<{ event: string }>(sql`SELECT event FROM audit ORDER BY json_extract(event, '$.definitionKind')`)
    expect(await db.execute(sql`SELECT event FROM outbox ORDER BY json_extract(event, '$.definitionKind')`)).toEqual(audit)
    expect(audit.map(row => JSON.parse(row.event))).toEqual([
      { id: expect.any(String), version: 1, kind: 'dbDefinitionCreated', operationId: statusInput.operationId,
        principalId: admin.id, definitionKind: 'status', definitionKey: 'review', definitionHash: workflow.result.canonicalHash,
        revision: 1, authorizationPolicyVersion: 'p1' },
      { id: expect.any(String), version: 1, kind: 'dbDefinitionCreated', operationId: typeInput.operationId,
        principalId: admin.id, definitionKind: 'type', definitionKey: 'book', definitionHash: type.result.canonicalHash,
        revision: 1, authorizationPolicyVersion: 'p1' },
    ])
    await expect(prepareCreateContentStatusD1(db, admin, { ...statusInput, definition: { ...status, label: 'Other' } }, deps))
      .rejects.toMatchObject({ code: 'operation-conflict' })
    await expect(prepareCreateContentStatusD1(db, { ...admin, tenantId: 'other' }, statusInput, deps))
      .rejects.toMatchObject({ code: 'operation-conflict' })
  })

  it('rejects reserved keys after authority and fences concurrent and historical claims', async () => {
    const db = await fixture()
    const submitted = { definition: bookType(), operationId: 'type' }
    const codeTypes = [defineContentType(bookType())]
    const codeStatuses = [defineContentStatus(status)]
    await expect(prepareCreateContentTypeD1(db, admin, { ...submitted, definition: { ...bookType(), key: true as never } }, deps))
      .rejects.toMatchObject({ code: 'invalid-definition', field: 'key' })
    await expect(prepareCreateContentStatusD1(db, admin, { definition: { ...status, key: true as never }, operationId: 'status' }, deps))
      .rejects.toMatchObject({ code: 'invalid-definition', field: 'key' })
    await expect(prepareCreateContentTypeD1(db, { ...admin, id: 'unknown' }, submitted, deps, { codeTypes }))
      .rejects.toMatchObject({ code: 'authorization-drift' })
    await expect(prepareCreateContentTypeD1(db, admin, submitted, deps, { codeTypes }))
      .rejects.toMatchObject({ code: 'definition-conflict' })
    await expect(prepareCreateContentStatusD1(db, admin, { definition: status, operationId: 'status' }, deps, { codeStatuses }))
      .rejects.toMatchObject({ code: 'definition-conflict' })
    const [first, race] = await Promise.all([
      prepareCreateContentTypeD1(db, admin, submitted, deps),
      prepareCreateContentTypeD1(db, admin, { ...submitted, operationId: 'race' }, deps),
    ])
    await db.batch(first.items)
    await expect(db.batch(race.items)).rejects.toSatisfy(isD1BatchError)
    await db.execute(sql`DELETE FROM content_type_definitions WHERE key = 'book'`)
    await expect(prepareCreateContentTypeD1(db, admin, { ...submitted, operationId: 'reuse-key' }, deps))
      .rejects.toMatchObject({ code: 'definition-conflict' })
  })

  it('aborts late-effect failures, authority drift, and changes to exact replay evidence', async () => {
    const db = await fixture()
    const submitted = { definition: status, operationId: 'status' }
    const invalid = await prepareCreateContentStatusD1(db, admin, submitted, {
      ...deps, prepareOutbox: prepare => prepare.prepare(sql`INSERT INTO outbox VALUES (NULL, NULL)`),
    })
    await expect(db.batch(invalid.items)).rejects.toSatisfy(isD1BatchError)
    expect(await db.execute(sql`SELECT id FROM audit`)).toEqual([])
    expect(await db.execute(sql`SELECT operation_id FROM content_lifecycle_journal`)).toEqual([])
    expect(await db.execute(sql`SELECT key FROM content_status_definitions`)).toEqual([])
    expect(await db.execute(sql`SELECT definition_key FROM content_definition_versions`)).toEqual([])

    const stale = await prepareCreateContentStatusD1(db, admin, submitted, deps)
    await db.execute(sql`UPDATE authority SET policy = 'p2'`)
    await expect(db.batch(stale.items)).rejects.toSatisfy(isD1BatchError)
    const current = await prepareCreateContentStatusD1(db, admin, submitted, deps)
    await db.batch(current.items)
    const replay = await prepareCreateContentStatusD1(db, admin, submitted, deps)
    await db.execute(sql`UPDATE content_lifecycle_journal SET payload = payload || ' ' WHERE operation_id = 'status'`)
    await expect(db.batch(replay.items)).rejects.toSatisfy(isD1BatchError)
    const freshReplay = await prepareCreateContentStatusD1(db, admin, submitted, deps)
    await db.execute(sql`DELETE FROM authority`)
    await expect(db.batch(freshReplay.items)).rejects.toSatisfy(isD1BatchError)
    expect(await db.execute(sql`SELECT id FROM audit`)).toHaveLength(1)
  })
})

const changeDeps: ContentStatusD1Dependencies = {
  ...deps,
  authorize(db, principal) {
    return deps.authorize(db, principal, 'createStatus', 'review')
  },
}

async function statusFixture() {
  const db = await fixture()
  const create = await prepareCreateContentStatusD1(db, admin, { operationId: 'status-review', definition: status }, deps)
  await db.batch(create.items)
  return db
}

const rejectStrategy = { kind: 'reject' } as const

describe('native D1 status preview and change', () => {
  it('guards preview authority and persists one exact impact before committing a status edit and replay', async () => {
    const db = await statusFixture()
    const input = { key: 'review', expectedVersion: 1, patch: { label: 'Needs review' }, strategy: rejectStrategy }
    const stale = await preparePreviewContentStatusChangeD1(db, admin, input, changeDeps)
    await db.execute(sql`UPDATE authority SET policy = 'p2'`)
    await expect(db.batch(stale.items)).rejects.toSatisfy(isD1BatchError)
    expect(await db.execute(sql`SELECT id FROM content_lifecycle_journal WHERE kind = 'definition-impact'`)).toEqual([])

    const preview = await preparePreviewContentStatusChangeD1(db, admin, input, changeDeps)
    await db.batch(preview.items)
    const replay = await preparePreviewContentStatusChangeD1(db, admin, input, changeDeps)
    await db.batch(replay.items)
    expect(replay.result).toEqual(preview.result)
    await expect(preparePreviewContentStatusChangeD1(db, admin, input, changeDeps, { codeStatuses: [defineContentStatus(status)] }))
      .rejects.toMatchObject({ code: 'code-definition-owned' })

    const applyInput = { impactToken: preview.result.token, operationId: 'status-change', strategy: rejectStrategy }
    const apply = await prepareApplyContentStatusChangeD1(db, admin, applyInput, changeDeps)
    await db.batch(apply.items)
    expect(apply.result).toMatchObject({ key: 'review', label: 'Needs review', revision: 2, version: 2 })
    expect(await resolveContentStatus(db, 'review')).toEqual(apply.result)
    const appliedReplay = await prepareApplyContentStatusChangeD1(db, admin, applyInput, changeDeps)
    await db.batch(appliedReplay.items)
    expect(appliedReplay.result).toEqual(apply.result)
    const changedEvents = sql`WHERE json_extract(event, '$.kind') = 'dbDefinitionChanged'`
    expect(await db.execute(sql`SELECT id FROM audit ${changedEvents}`)).toHaveLength(1)
    expect(await db.execute(sql`SELECT id FROM outbox ${changedEvents}`)).toHaveLength(1)
    await db.execute(sql`UPDATE content_lifecycle_journal SET payload = payload || ' ' WHERE operation_id = 'status-change'`)
    await expect(db.batch(appliedReplay.items)).rejects.toSatisfy(isD1BatchError)
    await expect(prepareApplyContentStatusChangeD1(db, { ...admin, tenantId: 'different' }, applyInput, changeDeps))
      .rejects.toMatchObject({ code: 'operation-conflict' })
  })

  it('guards exact referenced entries and mapping target and rolls all effects back on failure', async () => {
    const db = await statusFixture()
    const draft = defineContentStatus({ ...status, key: 'draft', label: 'Draft' })
    const opts = { codeStatuses: [draft] }
    await db.execute(sql`INSERT INTO content_entries (id, slug, type, title, body, status, visibility, author, created_at, updated_at)
      VALUES ('one', 'one', 'book', 'One', '', 'review', 'private', 'admin', '2026-01-01', '2026-01-01')`)
    const strategy = { kind: 'map', targetStatusKey: 'draft' } as const
    const input = { key: 'review', expectedVersion: 1, deactivate: true, strategy }
    const preview = await preparePreviewContentStatusChangeD1(db, admin, input, changeDeps, opts)
    await db.batch(preview.items)
    expect(preview.result.affectedCounts).toEqual({ entries: 1 })
    const applyInput = { impactToken: preview.result.token, operationId: 'map-review', strategy }
    const stale = await prepareApplyContentStatusChangeD1(db, admin, applyInput, changeDeps, opts)
    await db.execute(sql`UPDATE content_entries SET updated_at = '2026-01-02' WHERE id = 'one'`)
    await expect(db.batch(stale.items)).rejects.toSatisfy(isD1BatchError)
    await expect(prepareApplyContentStatusChangeD1(db, admin, applyInput, changeDeps, opts)).rejects.toMatchObject({ code: 'stale-impact' })
    await db.execute(sql`UPDATE content_entries SET updated_at = '2026-01-01' WHERE id = 'one'`)

    const reject = await preparePreviewContentStatusChangeD1(db, admin, { ...input, strategy: rejectStrategy }, changeDeps, opts)
    await db.batch(reject.items)
    await expect(prepareApplyContentStatusChangeD1(db, admin, { ...applyInput, impactToken: reject.result.token, strategy: rejectStrategy }, changeDeps, opts))
      .rejects.toMatchObject({ code: 'strategy-conflict' })

    const failure = await prepareApplyContentStatusChangeD1(db, admin, applyInput, {
      ...changeDeps, prepareOutbox: prepare => prepare.prepare(sql`INSERT INTO outbox VALUES (NULL, NULL)`),
    }, opts)
    await expect(db.batch(failure.items)).rejects.toSatisfy(isD1BatchError)
    expect(await db.execute(sql`SELECT status FROM content_entries WHERE id = 'one'`)).toEqual([{ status: 'review' }])
    expect(await resolveContentStatus(db, 'review')).toMatchObject({ active: true, revision: 1 })
    const applied = await prepareApplyContentStatusChangeD1(db, admin, applyInput, changeDeps, opts)
    await db.batch(applied.items)
    expect(applied.result).toMatchObject({ active: false, revision: 2 })
    expect(await db.execute(sql`SELECT status, status_definition_revision AS revision FROM content_entries WHERE id = 'one'`))
      .toEqual([{ status: 'draft', revision: 1 }])
  })
})

const typeChangeDeps: ContentTypeD1Dependencies = {
  ...deps,
  authorize(db, principal, key) {
    expect(db).not.toHaveProperty('batch')
    expect([undefined, 'book', 'library']).toContain(key)
    return deps.authorize(db, principal, 'createType', 'book')
  },
}

const rejectStrategies = [rejectStrategy]

async function typeFixture(definition = bookType()) {
  const db = await fixture()
  const creation = await prepareCreateContentTypeD1(db, admin, { operationId: 'create-book', definition }, deps)
  await db.batch(creation.items)
  return db
}

describe('native D1 compatible content type changes', () => {
  it('atomically reassigns a compatible type, guards sibling evidence, and rechecks destination authority on replay', async () => {
    const book = { ...bookType(), statusKeys: ['review'] }
    const db = await typeFixture(book)
    const library = await prepareCreateContentTypeD1(db, admin, {
      operationId: 'create-library', definition: { ...book, key: 'library' },
    }, deps)
    await db.batch(library.items)
    const workflow = await prepareCreateContentStatusD1(db, admin, { operationId: 'create-review', definition: status }, deps)
    await db.batch(workflow.items)
    await db.execute(sql`CREATE TABLE host_field_evidence (version INTEGER NOT NULL)`)
    await db.execute(sql`INSERT INTO host_field_evidence VALUES (1)`)
    await db.execute(sql`INSERT INTO content_entries (id,slug,type,title,body,status,visibility,author,created_at,updated_at,parent_id)
      VALUES ('source','parent','book','Parent','','review','private','admin','2026-01-01','2026-01-01',NULL),
        ('child','child','book','Child','','review','private','admin','2026-01-01','2026-01-01','source')`)
    const strategies = [{ kind: 'reassignType', targetTypeKey: 'library' }] as const
    const input = { key: 'book', expectedVersion: 1, delete: true, strategies }
    const options = { reassignment: {
      async verify(reader: Parameters<ContentTypeReassignmentCompatibility['verify']>[0]) {
        return canonicalContentMigrationHash(await reader.execute(sql`SELECT version FROM host_field_evidence`))
      },
    } }
    await db.execute(sql`INSERT INTO content_entries (id,slug,type,title,body,status,visibility,author,created_at,updated_at)
      VALUES ('collision','child','library','Collision','','review','private','admin','2026-01-01','2026-01-01')`)
    await expect(preparePreviewContentTypeChangeD1(db, admin, input, typeChangeDeps, options))
      .rejects.toMatchObject({ code: 'strategy-conflict' })
    await db.execute(sql`DELETE FROM content_entries WHERE id = 'collision'`)

    let reads = 0
    const observed: typeof db = {
      ...db,
      execute(query) { reads++; return db.execute(query) },
    }
    const preview = await preparePreviewContentTypeChangeD1(observed, admin, input, typeChangeDeps, options)
    expect(reads + preview.items.length + 5).toBeLessThanOrEqual(50)
    expect(preview.result.affectedCounts).toEqual({ entries: 2 })
    await db.batch(preview.items)
    const apply = { impactToken: preview.result.token, operationId: 'reassign-book', strategies }
    reads = 0
    const original = await prepareApplyContentTypeChangeD1(observed, admin, apply, typeChangeDeps, options)
    expect(reads + original.items.length + 5).toBeLessThanOrEqual(50)
    await db.execute(sql`UPDATE host_field_evidence SET version = 2`)
    await expect(db.batch(original.items)).rejects.toSatisfy(isD1BatchError)
    await expect(prepareApplyContentTypeChangeD1(db, admin, apply, typeChangeDeps, options)).rejects.toMatchObject({ code: 'stale-impact' })
    await db.execute(sql`UPDATE host_field_evidence SET version = 1`)

    const failed = await prepareApplyContentTypeChangeD1(db, admin, apply, {
      ...typeChangeDeps, prepareOutbox: prepare => prepare.prepare(sql`INSERT INTO outbox VALUES (NULL, NULL)`),
    }, options)
    await expect(db.batch(failed.items)).rejects.toSatisfy(isD1BatchError)
    expect(await db.execute(sql`SELECT COUNT(*) AS count FROM content_entries WHERE type = 'book'`)).toEqual([{ count: 2 }])
    await db.batch(original.items)
    expect(original.result).toBeNull()
    expect(await db.execute(sql`SELECT id, parent_id AS parent, status, type_definition_revision AS revision FROM content_entries
      WHERE type = 'library' ORDER BY id`)).toEqual([
      { id: 'child', parent: 'source', status: 'review', revision: 1 },
      { id: 'source', parent: null, status: 'review', revision: 1 },
    ])
    expect(await db.execute(sql`SELECT revision FROM content_definition_versions WHERE definition_kind = 'type' AND definition_key = 'book' ORDER BY revision`))
      .toEqual([{ revision: 1 }, { revision: 2 }])
    const replay = await prepareApplyContentTypeChangeD1(db, admin, apply, typeChangeDeps, options)
    await db.batch(replay.items)
    expect(replay.result).toBeNull()
    await expect(prepareApplyContentTypeChangeD1(db, admin, apply, {
      ...typeChangeDeps,
      async authorize(reader, principal, key) {
        if (key === 'library') throw new ContentDefinitionError('authorization-drift', 'unavailable')
        return typeChangeDeps.authorize(reader, principal, key)
      },
    }, options)).rejects.toMatchObject({ code: 'authorization-drift' })
  })

  it('uses the same compatibility and immutable pin in a PostgreSQL callback transaction', async () => {
    const postgres = await lifecycleFixture()
    const auth = { assert: async () => ({ policyVersion: 'p1' }) }
    const effects = { audit: { record: async () => {} }, outbox: { enqueue: async () => {} } }
    const id = crypto.randomUUID()
    const strategies = [{ kind: 'reassignType', targetTypeKey: 'library' }] as const
    try {
      await postgres.db.transaction(async tx => {
        await createContentType(tx, admin, { definition: { ...bookType(), key: 'library' }, operationId: 'pg-library' }, auth, effects)
        await tx.execute(sql`INSERT INTO content_entries (id,slug,type,title,body,status,visibility,author,created_at,updated_at,last_edited_by)
          VALUES (${id},'original','book','Original','','draft','private','admin','2026-01-01','2026-01-01','admin')`)
      })
      const preview = await postgres.db.transaction(tx => previewContentTypeChange(tx, admin,
        { key: 'book', expectedVersion: 1, delete: true, strategies }, auth))
      const result = await postgres.db.transaction(tx => applyContentTypeChange(tx, admin,
        { impactToken: preview.token, operationId: 'pg-reassign-book', strategies }, auth, effects))
      expect(result).toBeNull()
      const moved = await postgres.db.execute(sql`SELECT type, type_definition_revision AS revision FROM content_entries WHERE id = ${id}`)
      expect(moved).toEqual(expect.objectContaining({ rows: [{ type: 'library', revision: 1 }] }))
    } finally {
      await postgres.stop()
    }
  })

  it('matches PostgreSQL behavior, scopes evidence to the edited type, and replays without new effects', async () => {
    const db = await typeFixture()
    const postgres = await lifecycleFixture()
    try {
      const input = { key: 'book', expectedVersion: 1, patch: { description: 'Long-form books' }, strategies: rejectStrategies }
      const preview = await preparePreviewContentTypeChangeD1(db, admin, input, typeChangeDeps)
      await db.execute(sql`INSERT INTO content_entries (id,slug,type,title,body,status,visibility,author,created_at,updated_at)
        VALUES ('elsewhere','elsewhere','other-type','Elsewhere','','draft','private','admin','2026-01-01','2026-01-01')`)
      await db.execute(sql`INSERT INTO content_type_definitions
        (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at)
        SELECT 'other-type', origin, version, active, current_revision, canonical_hash, definition, created_at, updated_at
        FROM content_type_definitions WHERE key = 'book'`)
      await db.batch(preview.items)
      const replayPreview = await preparePreviewContentTypeChangeD1(db, admin, input, typeChangeDeps)
      await db.batch(replayPreview.items)
      expect(replayPreview.result).toEqual(preview.result)

      const apply = { impactToken: preview.result.token, operationId: 'edit-book', strategies: rejectStrategies }
      const prepared = await prepareApplyContentTypeChangeD1(db, admin, apply, typeChangeDeps)
      await db.execute(sql`UPDATE content_type_definitions SET version = 2 WHERE key = 'other-type'`)
      await db.batch(prepared.items)
      const authorization = { assert: async () => ({ policyVersion: 'p1' }) }
      const effects = { audit: { record: async () => {} }, outbox: { enqueue: async () => {} } }
      const reference = await postgres.db.transaction(async tx => {
        const impact = await previewContentTypeChange(tx, admin, input, authorization)
        return applyContentTypeChange(tx, admin, { ...apply, impactToken: impact.token }, authorization, effects)
      })
      expect(prepared.result).toEqual(reference)
      const replay = await prepareApplyContentTypeChangeD1(db, admin, apply, typeChangeDeps)
      await db.batch(replay.items)
      expect(replay.result).toEqual(prepared.result)
      expect(await db.execute(sql`SELECT event FROM audit WHERE json_extract(event, '$.kind') = 'dbDefinitionChanged'`))
        .toHaveLength(1)
      expect(await db.execute(sql`SELECT id FROM outbox WHERE json_extract(event, '$.kind') = 'dbDefinitionChanged'`))
        .toHaveLength(1)
      await expect(prepareApplyContentTypeChangeD1(db, { ...admin, tenantId: 'other' }, apply, typeChangeDeps))
        .rejects.toMatchObject({ code: 'operation-conflict' })
    } finally {
      await postgres.stop()
    }
  })

  it('counts and fences taxonomy assignments before rejecting a narrowing', async () => {
    const db = await typeFixture({ ...bookType(), taxonomies: ['topic'] })
    const input = { key: 'book', expectedVersion: 1, patch: { taxonomies: [] }, strategies: rejectStrategies }
    await db.execute(sql`INSERT INTO content_entries (id,slug,type,title,body,status,visibility,author,created_at,updated_at)
      VALUES ('one','one','book','One','','draft','private','admin','2026-01-01','2026-01-01')`)
    await db.execute(sql`INSERT INTO content_terms VALUES ('topic-one', 'topic')`)
    const stale = await preparePreviewContentTypeChangeD1(db, admin, input, typeChangeDeps)
    await db.execute(sql`INSERT INTO content_entry_terms VALUES ('one', 'topic-one')`)
    await expect(db.batch(stale.items)).rejects.toSatisfy(isD1BatchError)
    const current = await preparePreviewContentTypeChangeD1(db, admin, input, typeChangeDeps)
    await db.batch(current.items)
    expect(current.result.affectedCounts).toEqual({ entries: 1, 'taxonomy:topic': 1 })
    expect(current.result.incompatibilities).toEqual(['taxonomy:topic'])
    await expect(prepareApplyContentTypeChangeD1(db, admin, {
      impactToken: current.result.token, operationId: 'narrow-book', strategies: rejectStrategies,
    }, typeChangeDeps)).rejects.toMatchObject({ code: 'strategy-conflict' })
    expect(await db.execute(sql`SELECT term_id FROM content_entry_terms`)).toEqual([{ term_id: 'topic-one' }])
  })

  it('fences revocation and outbox failure, and deletes an unreferenced type with a replayable result', async () => {
    const db = await typeFixture()
    const previewInput = { key: 'book', expectedVersion: 1, delete: true, strategies: rejectStrategies }
    await expect(preparePreviewContentTypeChangeD1(db, admin, previewInput, typeChangeDeps, { codeTypes: [defineContentType(bookType())] }))
      .rejects.toMatchObject({ code: 'code-definition-owned' })
    await expect(preparePreviewContentTypeChangeD1(db, admin, { ...previewInput, strategies: [{ kind: 'reassignType', targetTypeKey: 'library' }] }, typeChangeDeps))
      .rejects.toMatchObject({ code: 'strategy-conflict' })
    const preview = await preparePreviewContentTypeChangeD1(db, admin, previewInput, typeChangeDeps)
    await db.batch(preview.items)
    const apply = { impactToken: preview.result.token, operationId: 'delete-book', strategies: rejectStrategies }
    const prepared = await prepareApplyContentTypeChangeD1(db, admin, apply, typeChangeDeps)
    await db.execute(sql`UPDATE authority SET policy = 'p2'`)
    await expect(db.batch(prepared.items)).rejects.toSatisfy(isD1BatchError)
    await expect(prepareApplyContentTypeChangeD1(db, admin, apply, typeChangeDeps))
      .rejects.toMatchObject({ code: 'authorization-drift' })
    await db.execute(sql`UPDATE authority SET policy = 'p1'`)
    const failed = await prepareApplyContentTypeChangeD1(db, admin, apply, {
      ...typeChangeDeps, prepareOutbox: prepare => prepare.prepare(sql`INSERT INTO outbox VALUES (NULL, NULL)`),
    })
    await expect(db.batch(failed.items)).rejects.toSatisfy(isD1BatchError)
    expect(await resolveContentType(db, 'book')).toMatchObject({ version: 1, revision: 1 })
    expect(await db.execute(sql`SELECT operation_id FROM content_lifecycle_journal WHERE operation_id = 'delete-book'`)).toEqual([])

    await db.batch(prepared.items)
    expect(prepared.result).toBeNull()
    await expect(resolveContentType(db, 'book')).rejects.toMatchObject({ code: 'definition-not-found' })
    const replay = await prepareApplyContentTypeChangeD1(db, admin, apply, typeChangeDeps)
    await db.batch(replay.items)
    expect(replay.result).toBeNull()
    await db.execute(sql`UPDATE content_lifecycle_journal SET state = 'changed' WHERE operation_id = ${`impact:${apply.impactToken}`}`)
    await expect(db.batch(replay.items)).rejects.toSatisfy(isD1BatchError)
    await expect(prepareApplyContentTypeChangeD1(db, admin, apply, typeChangeDeps))
      .rejects.toMatchObject({ code: 'stale-impact' })
  })
})

describe('native type data migration', () => {
  it('maps original statuses, flattens parents, detaches scoped terms, and retains dormant features', async () => {
    const definition = { ...bookType(), statusKeys: ['draft', 'review', 'archive'], taxonomies: ['topic', 'category'] }
    const db = await typeFixture(definition)
    for (const key of ['draft', 'review', 'archive']) {
      const created = await prepareCreateContentStatusD1(db, admin, {
        operationId: `status:${key}`, definition: { ...status, key, label: key },
      }, { ...deps, authorize: (reader, principal) => deps.authorize(reader, principal, 'createStatus', 'review') })
      await db.batch(created.items)
    }
    await db.execute(sql`INSERT INTO content_entries
      (id,slug,type,title,body,status,visibility,author,created_at,updated_at,parent_id,excerpt)
      VALUES ('root','root','book','Root','','draft','private','admin','2026-01-01','2026-01-01',NULL,''),
        ('child','child','book','Child','','review','private','admin','2026-01-01','2026-01-01','root','Retained excerpt'),
        ('other','other','other-type','Other','','draft','private','admin','2026-01-01','2026-01-01',NULL,'')`)
    await db.execute(sql`INSERT INTO content_terms VALUES ('topic-one','topic'), ('category-one','category')`)
    await db.execute(sql`INSERT INTO content_entry_terms VALUES
      ('child','topic-one'), ('child','category-one'), ('other','topic-one')`)
    const strategies = [
      { kind: 'mapStatus', mappings: { draft: 'review', review: 'archive' } },
      { kind: 'flattenHierarchy' },
      { kind: 'detachTaxonomies', taxonomyKeys: ['topic'] },
      { kind: 'retainDormantFeatureData', features: ['excerpt'] },
    ] as const
    const preview = await preparePreviewContentTypeChangeD1(db, admin, {
      key: 'book', expectedVersion: 1, strategies, patch: {
        statusKeys: ['review', 'archive'], hierarchical: false, taxonomies: ['category'],
        supports: definition.supports.filter(feature => feature !== 'excerpt'),
      },
    }, typeChangeDeps)
    await db.batch(preview.items)
    expect(preview.result.affectedCounts).toMatchObject({
      entries: 2, 'status:draft': 1, hierarchy: 1, 'taxonomy:topic': 1, 'feature:excerpt': 1,
    })
    const input = { impactToken: preview.result.token, operationId: 'migrate-book', strategies }
    const stale = await prepareApplyContentTypeChangeD1(db, admin, input, typeChangeDeps)
    await db.execute(sql`INSERT INTO content_definition_versions
      (definition_kind,definition_key,revision,canonical_hash,definition,origin,created_at)
      SELECT definition_kind,definition_key,2,canonical_hash,definition,origin,created_at
      FROM content_definition_versions WHERE definition_kind = 'status' AND definition_key = 'archive' AND revision = 1`)
    await db.execute(sql`UPDATE content_status_definitions SET current_revision = 2 WHERE key = 'archive'`)
    await expect(db.batch(stale.items)).rejects.toSatisfy(isD1BatchError)
    await db.execute(sql`UPDATE content_definition_versions SET definition = '{}'
      WHERE definition_kind = 'status' AND definition_key = 'archive' AND revision = 2`)
    await expect(prepareApplyContentTypeChangeD1(db, admin, input, typeChangeDeps))
      .rejects.toMatchObject({ code: 'strategy-conflict', detail: expect.stringContaining('immutable revision') })
    await db.execute(sql`UPDATE content_definition_versions SET definition = (
      SELECT definition FROM content_status_definitions WHERE key = 'archive'
    ) WHERE definition_kind = 'status' AND definition_key = 'archive' AND revision = 2`)
    const failure = await prepareApplyContentTypeChangeD1(db, admin, input, {
      ...typeChangeDeps, prepareOutbox: prepare => prepare.prepare(sql`INSERT INTO outbox VALUES (NULL, NULL)`),
    })
    await expect(db.batch(failure.items)).rejects.toSatisfy(isD1BatchError)
    expect(await db.execute(sql`SELECT status, parent_id FROM content_entries WHERE id = 'child'`))
      .toEqual([{ status: 'review', parent_id: 'root' }])
    const ready = await prepareApplyContentTypeChangeD1(db, admin, input, typeChangeDeps)
    await db.batch(ready.items)
    expect(await db.execute(sql`SELECT id,status,status_definition_revision AS revision,parent_id,excerpt
      FROM content_entries WHERE type = 'book' ORDER BY id`)).toEqual([
      { id: 'child', status: 'archive', revision: 2, parent_id: null, excerpt: 'Retained excerpt' },
      { id: 'root', status: 'review', revision: 1, parent_id: null, excerpt: '' },
    ])
    expect(await db.execute(sql`SELECT entry_id,term_id FROM content_entry_terms ORDER BY entry_id`)).toEqual([
      { entry_id: 'child', term_id: 'category-one' }, { entry_id: 'other', term_id: 'topic-one' },
    ])
    const replay = await prepareApplyContentTypeChangeD1(db, admin, input, typeChangeDeps)
    await db.batch(replay.items)
    expect(replay.result).toEqual(ready.result)
  })

  it('requires complete narrowing coverage and supports deactivation with existing entries', async () => {
    const db = await typeFixture()
    await db.execute(sql`INSERT INTO content_entries
      (id,slug,type,title,body,status,visibility,author,created_at,updated_at,parent_id,excerpt)
      VALUES ('root','root','book','Root','','draft','private','admin','2026-01-01','2026-01-01',NULL,'Stored')`)
    const flatten = [{ kind: 'flattenHierarchy' }] as const
    const incompatible = await preparePreviewContentTypeChangeD1(db, admin, {
      key: 'book', expectedVersion: 1, strategies: flatten,
      patch: { supports: bookType().supports.filter(feature => feature !== 'excerpt') },
    }, typeChangeDeps)
    await db.batch(incompatible.items)
    await expect(prepareApplyContentTypeChangeD1(db, admin, {
      impactToken: incompatible.result.token, operationId: 'incomplete', strategies: flatten,
    }, typeChangeDeps)).rejects.toMatchObject({ code: 'strategy-conflict', detail: expect.stringContaining('feature:excerpt') })

    const deactivate = [{ kind: 'deactivate' }] as const
    const impact = await preparePreviewContentTypeChangeD1(db, admin, {
      key: 'book', expectedVersion: 1, deactivate: true, strategies: deactivate,
    }, typeChangeDeps)
    await db.batch(impact.items)
    expect(impact.result.incompatibilities).toEqual(['deactivate-with-entries'])
    const applied = await prepareApplyContentTypeChangeD1(db, admin, {
      impactToken: impact.result.token, operationId: 'deactivate-book', strategies: deactivate,
    }, typeChangeDeps)
    await db.batch(applied.items)
    expect(applied.result).toMatchObject({ active: false, revision: 2 })
    expect(await db.execute(sql`SELECT excerpt FROM content_entries WHERE id = 'root'`)).toEqual([{ excerpt: 'Stored' }])
  })

  it('guards an exact immutable backup and leaves values untouched on a failed purge batch', async () => {
    const db = await typeFixture()
    await db.execute(sql`CREATE TABLE definition_backups (id TEXT PRIMARY KEY, payload TEXT NOT NULL)`)
    await db.execute(sql`INSERT INTO content_entries
      (id,slug,type,title,body,status,visibility,author,created_at,updated_at,excerpt)
      VALUES ('root','root','book','Root','','draft','private','admin','2026-01-01','2026-01-01','Saved for recovery')`)
    const backupId = 'excerpt-backup'
    const strategies = [{ kind: 'purgeFeatureData', features: ['excerpt'], backupId }] as const
    const preview = await preparePreviewContentTypeChangeD1(db, admin, {
      key: 'book', expectedVersion: 1, strategies,
      patch: { supports: bookType().supports.filter(feature => feature !== 'excerpt') },
    }, typeChangeDeps)
    await db.batch(preview.items)
    const { corpusHash, corpusVersion } = preview.result
    const manifest: ContentBackupManifest = {
      id: backupId, corpusHash, corpusVersion, immutable: true, itemCounts: { 'feature:excerpt': 1 }, byteCount: 20,
      scopeHash: await canonicalContentMigrationHash({ definitionKey: 'book', features: ['excerpt'], policyVersion: 'p1', corpusHash, corpusVersion }),
    }
    const record = async (value: ContentBackupManifest) => {
      await db.execute(sql`INSERT INTO definition_backups (id,payload) VALUES (${backupId}, ${JSON.stringify(value)})
        ON CONFLICT(id) DO UPDATE SET payload = excluded.payload`)
    }
    const backups: ContentBackupStore = {
      async verify(reader, id) {
        const [row] = await reader.execute<{ payload: string }>(sql`SELECT payload FROM definition_backups WHERE id = ${id}`)
        return JSON.parse(row!.payload) as ContentBackupManifest
      },
      async read() { throw new Error('restore is a separate operation') },
    }
    const input = { impactToken: preview.result.token, operationId: 'purge-book', strategies }
    await expect(prepareApplyContentTypeChangeD1(db, admin, input, typeChangeDeps)).rejects.toMatchObject({ code: 'backup-required' })
    const opts = { destructive: { backups } }
    for (const wrong of [
      { ...manifest, corpusVersion: 'stale' }, { ...manifest, itemCounts: { 'feature:excerpt': 0 } },
      { ...manifest, itemCounts: { 'feature:excerpt': 1, 'extra:scope': 1 } },
    ]) {
      await record(wrong)
      await expect(prepareApplyContentTypeChangeD1(db, admin, input, typeChangeDeps, opts))
        .rejects.toMatchObject({ code: 'backup-mismatch' })
    }
    await record(manifest)
    const stale = await prepareApplyContentTypeChangeD1(db, admin, input, typeChangeDeps, opts)
    await db.execute(sql`UPDATE definition_backups SET payload = payload || ' ' WHERE id = ${backupId}`)
    await expect(db.batch(stale.items)).rejects.toSatisfy(isD1BatchError)
    const failed = await prepareApplyContentTypeChangeD1(db, admin, input, {
      ...typeChangeDeps, prepareOutbox: prepare => prepare.prepare(sql`INSERT INTO outbox VALUES (NULL, NULL)`),
    }, opts)
    await expect(db.batch(failed.items)).rejects.toSatisfy(isD1BatchError)
    expect(await db.execute(sql`SELECT excerpt FROM content_entries WHERE id = 'root'`)).toEqual([{ excerpt: 'Saved for recovery' }])
    expect(await resolveContentType(db, 'book')).toMatchObject({ revision: 1 })

    const apply = await prepareApplyContentTypeChangeD1(db, admin, input, typeChangeDeps, opts)
    await db.batch(apply.items)
    expect(await db.execute(sql`SELECT excerpt FROM content_entries WHERE id = 'root'`)).toEqual([{ excerpt: '' }])
    expect(await db.execute(sql`SELECT json_extract(event, '$.backupIds[0]') AS "backupId"
      FROM audit WHERE json_extract(event, '$.operationId') = 'purge-book'`)).toEqual([{ backupId }])
    const replay = await prepareApplyContentTypeChangeD1(db, admin, input, typeChangeDeps)
    await db.batch(replay.items)
    expect(replay.result).toEqual(apply.result)
  })
})

async function restoreStore(db: Awaited<ReturnType<typeof fixture>>, payload: ContentBackupPayload) {
  const serialized = JSON.stringify(payload)
  const manifest: ContentBackupManifest = {
    id: 'restorable', scopeHash: 'scope', corpusVersion: 'v1', corpusHash: 'hash',
    itemCounts: { 'feature:excerpt': payload.entries?.length ?? 0 },
    byteCount: new TextEncoder().encode(serialized).byteLength, immutable: true,
  }
  await db.execute(sql`CREATE TABLE definition_backups (id TEXT PRIMARY KEY, manifest TEXT NOT NULL, payload TEXT NOT NULL)`)
  await db.execute(sql`INSERT INTO definition_backups VALUES (${manifest.id},${JSON.stringify(manifest)},${serialized})`)
  const backups: ContentBackupStore = {
    async verify(reader, id) {
      const [row] = await reader.execute<{ manifest: string; payload: string }>(
        sql`SELECT manifest,payload FROM definition_backups WHERE id = ${id}`,
      )
      if (!row) throw new ContentDefinitionError('backup-mismatch', 'backup is unavailable')
      const stored = JSON.parse(row.manifest) as ContentBackupManifest
      if (new TextEncoder().encode(row.payload).byteLength !== stored.byteCount) {
        throw new ContentDefinitionError('backup-mismatch', 'backup byte count changed')
      }
      return stored
    },
    async read(reader, reference) {
      const [row] = await reader.execute<{ payload: string }>(sql`SELECT payload FROM definition_backups WHERE id = ${reference.id}`)
      return { manifest: reference, payload: JSON.parse(row!.payload) as ContentSchemaValue }
    },
  }
  return { manifest, destructive: { backups } }
}

describe('native D1 Content backup restore', () => {
  it('restores parent edits together and fences external ancestor drift and cycles', async () => {
    const original = { ...bookType(), hierarchical: true }
    const db = await typeFixture({ ...original, hierarchical: false })
    const entryIds = ['child', 'parent', 'ancestor', 'top']
    await db.execute(sql`INSERT INTO content_entries
      (id,slug,type,title,body,status,visibility,author,created_at,updated_at,parent_id)
      SELECT value,value,'book',value,'','draft','private','admin','2026-01-01','2026-01-01',
        CASE WHEN value IN ('parent','top') THEN 'child' ELSE NULL END FROM json_each(${JSON.stringify(entryIds)})`)
    const payload: ContentBackupPayload = {
      version: 1, typeDefinitions: [{ key: 'book', definition: original }],
      entries: [{ id: 'child', parentId: 'parent' }, { id: 'parent', parentId: 'ancestor' }, { id: 'top', parentId: null }],
    }
    const { manifest, destructive } = await restoreStore(db, payload)
    const preview = await preparePreviewContentBackupRestoreD1(db, admin, manifest, typeChangeDeps, destructive)
    expect(preview.result.destinationCorpusHash).toBe(await contentBackupDestinationHash(db, payload))
    await db.batch(preview.items)
    const input = { ...preview.result, operationId: 'restore-parents' }
    const pending = await prepareRestoreContentBackupD1(db, admin, input, typeChangeDeps, destructive)
    await db.execute(sql`UPDATE content_entries SET parent_id = 'child' WHERE id = 'ancestor'`)
    await expect(db.batch(pending.items)).rejects.toSatisfy(isD1BatchError)
    await expect(preparePreviewContentBackupRestoreD1(db, admin, manifest, typeChangeDeps, destructive))
      .rejects.toMatchObject({ code: 'backup-mismatch', detail: expect.stringContaining('cyclic') })
    await db.execute(sql`UPDATE content_entries SET parent_id = 'top' WHERE id = 'ancestor'`)
    await expect(prepareRestoreContentBackupD1(db, admin, input, typeChangeDeps, destructive))
      .rejects.toMatchObject({ code: 'stale-impact' })
    const current = await preparePreviewContentBackupRestoreD1(db, admin, manifest, typeChangeDeps, destructive)
    const restore = await prepareRestoreContentBackupD1(db, admin, { ...current.result, operationId: input.operationId }, typeChangeDeps, destructive)
    await db.execute(sql`UPDATE content_entries SET deleted_at = '2026-01-01' WHERE id = 'top'`)
    await expect(db.batch(restore.items)).rejects.toSatisfy(isD1BatchError)
    await expect(preparePreviewContentBackupRestoreD1(db, admin, manifest, typeChangeDeps, destructive))
      .rejects.toMatchObject({ code: 'backup-mismatch', detail: expect.stringContaining('live ancestor') })
    expect(await db.execute(sql`SELECT id, parent_id FROM content_entries WHERE id IN ('child','parent','top') ORDER BY id`))
      .toEqual([{ id: 'child', parent_id: null }, { id: 'parent', parent_id: 'child' }, { id: 'top', parent_id: 'child' }])
    await db.execute(sql`UPDATE content_entries SET deleted_at = NULL WHERE id = 'top'`)
    await db.batch(restore.items)
    expect(await db.execute(sql`SELECT id, parent_id FROM content_entries ORDER BY id`)).toEqual([
      { id: 'ancestor', parent_id: 'top' }, { id: 'child', parent_id: 'parent' },
      { id: 'parent', parent_id: 'ancestor' }, { id: 'top', parent_id: null },
    ])
  })

  it('uses the canonical destination hash and restores eighty entries and a definition with compact exact writes', async () => {
    const original = bookType()
    const db = await typeFixture({ ...original, supports: original.supports.filter(feature => feature !== 'excerpt') })
    const ids = Array.from({ length: 80 }, (_, index) => `item-${index}`)
    await db.execute(sql`INSERT INTO content_entries (id,slug,type,title,body,status,visibility,author,created_at,updated_at,format)
      SELECT value,value,'book',value,'','draft','private','admin','2026-01-01','2026-01-01','standard'
      FROM json_each(${JSON.stringify(ids)})`)
    const payload: ContentBackupPayload = {
      version: 1, typeDefinitions: [{ key: 'book', definition: original }],
      entries: ids.map((id, index) => ({ id, excerpt: `Recovered ${index}`, ...(index === 0 ? { format: null } : {}) })),
    }
    const { manifest, destructive } = await restoreStore(db, payload)
    const preview = await preparePreviewContentBackupRestoreD1(db, admin, manifest, typeChangeDeps, destructive)
    await db.batch(preview.items)
    expect(preview.result.destinationCorpusHash).toBe(await contentBackupDestinationHash(db, payload))
    const input = { ...preview.result, operationId: 'restore-large' }
    const restore = await prepareRestoreContentBackupD1(db, admin, input, typeChangeDeps, destructive)
    expect(restore.items.length).toBeLessThan(30)
    await db.batch(restore.items)
    expect(restore.result.restoredCounts).toEqual({ entries: 80, typeDefinitions: 1 })
    expect(await resolveContentType(db, 'book')).toMatchObject({ revision: 2, supports: expect.arrayContaining(['excerpt']) })
    expect(await db.execute(sql`SELECT id,excerpt,format,type_definition_revision AS revision FROM content_entries
      WHERE id IN ('item-0','item-1') ORDER BY id`)).toEqual([
      { id: 'item-0', excerpt: 'Recovered 0', format: null, revision: 2 },
      { id: 'item-1', excerpt: 'Recovered 1', format: 'standard', revision: 2 },
    ])
    const replay = await prepareRestoreContentBackupD1(db, admin, input, typeChangeDeps, destructive)
    await db.batch(replay.items)
    expect(replay.result).toEqual(restore.result)
    expect(await db.execute(sql`SELECT id FROM audit WHERE json_extract(event, '$.kind') = 'backupRestored'`)).toHaveLength(1)
    await expect(prepareRestoreContentBackupD1(db, admin, input, {
      ...typeChangeDeps,
      authorize(reader, principal, key) {
        if (key === 'book') throw new ContentDefinitionError('authorization-drift', 'restore grant denied')
        return typeChangeDeps.authorize(reader, principal, key)
      },
    }, destructive)).rejects.toMatchObject({ code: 'authorization-drift' })
  })

  it('guards immutable backup and destination drift and rolls back a late restore effect', async () => {
    const db = await typeFixture()
    await db.execute(sql`INSERT INTO content_entries (id,slug,type,title,body,status,visibility,author,created_at,updated_at)
      VALUES ('restore-entry','restore-entry','book','Restore entry','','draft','private','admin','2026-01-01','2026-01-01')`)
    const payload: ContentBackupPayload = {
      version: 1, typeDefinitions: [{ key: 'book', definition: bookType() }],
      entries: [{ id: 'restore-entry', featuredMedia: { key: 'restored', url: 'https://example.test/media' }, excerpt: 'Snapshot' }],
    }
    const { manifest, destructive } = await restoreStore(db, payload)
    await expect(preparePreviewContentBackupRestoreD1(db, admin, manifest, typeChangeDeps, destructive, { codeTypes: [defineContentType(bookType())] }))
      .rejects.toMatchObject({ code: 'code-definition-owned' })
    const preview = await preparePreviewContentBackupRestoreD1(db, admin, manifest, typeChangeDeps, destructive)
    await db.execute(sql`UPDATE content_entries SET excerpt = 'Changed' WHERE id = 'restore-entry'`)
    await expect(db.batch(preview.items)).rejects.toSatisfy(isD1BatchError)
    await expect(prepareRestoreContentBackupD1(db, admin, { ...preview.result, operationId: 'restore-stale' }, typeChangeDeps, destructive))
      .rejects.toMatchObject({ code: 'stale-impact' })
    await db.execute(sql`UPDATE content_entries SET excerpt = '' WHERE id = 'restore-entry'`)
    const input = { ...preview.result, operationId: 'restore-failure' }
    const ready = await prepareRestoreContentBackupD1(db, admin, input, typeChangeDeps, destructive)
    await db.execute(sql`UPDATE definition_backups SET payload = payload || ' '`)
    await expect(db.batch(ready.items)).rejects.toSatisfy(isD1BatchError)
    await db.execute(sql`UPDATE definition_backups SET payload = RTRIM(payload)`)
    const late = await prepareRestoreContentBackupD1(db, admin, input, {
      ...typeChangeDeps, prepareOutbox: prepare => prepare.prepare(sql`INSERT INTO outbox VALUES (NULL,NULL)`),
    }, destructive)
    await expect(db.batch(late.items)).rejects.toSatisfy(isD1BatchError)
    expect(await db.execute(sql`SELECT excerpt,featured_media FROM content_entries WHERE id = 'restore-entry'`))
      .toEqual([{ excerpt: '', featured_media: null }])
    expect(await resolveContentType(db, 'book')).toMatchObject({ revision: 1 })
    expect(await db.execute(sql`SELECT operation_id FROM content_lifecycle_journal WHERE operation_id = 'restore-failure'`)).toEqual([])
    await db.batch(ready.items)
    const [restored] = await db.execute<{ excerpt: string; featuredMedia: string }>(
      sql`SELECT excerpt,featured_media AS "featuredMedia" FROM content_entries WHERE id = 'restore-entry'`,
    )
    expect(restored?.excerpt).toBe('Snapshot')
    expect(JSON.parse(restored!.featuredMedia)).toEqual(payload.entries?.[0]?.featuredMedia)
  })
})
