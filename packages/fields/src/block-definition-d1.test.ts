import { createD1Client, isD1BatchError, type D1Client } from '@openprim/db/sqlite/d1'
import { sql, type SQLWrapper } from 'drizzle-orm'
import { Miniflare } from 'miniflare'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  defineFieldBlock,
  canonicalFieldsMigrationHash,
  resolveFieldBlocks,
  resolveFieldDefinitionVersion,
  resolveFieldGroups,
  type EntityRef,
  type FieldsAction,
  type FieldsBackupManifest,
  type FieldStorageValue,
  type FieldBlockDefinition,
  type FieldGroup,
  type FieldsContext,
} from './index.js'
import {
  exportFieldBlockBackupD1,
  prepareApplyFieldBlockChangeD1,
  prepareCreateFieldBlockD1,
  prepareRestoreFieldBlockBackupD1,
  previewFieldBlockBackupRestoreD1,
  previewFieldBlockChangeD1,
  type D1FieldBlockCreateInput,
  type D1FieldBlockChangeInput,
} from './blocks.js'
import { prepareCreateFieldGroupD1 } from './definition-lifecycle.js'
import type { Actor } from '@openprim/util/actor'
import { fieldsRecursiveEavForwardMigrationSql } from './migrations/recursive-eav.js'
import { fieldsRuntimeMigrationSql } from './revisions.js'

const group: FieldGroup = {
  key: 'profile', title: 'Profile', active: true,
  location: [[{ parameter: 'entityType', operator: 'eq', value: 'content' }]],
  fields: [{ key: 'headline', name: 'headline', label: 'Headline', type: 'text', settings: {} }],
}
const hero: FieldBlockDefinition = { key: 'hero', title: 'Hero', fieldGroupKeys: [group.key] }
const section: FieldBlockDefinition = {
  key: 'section', title: 'Section', fieldGroupKeys: [group.key], supports: { innerBlocks: true },
  template: [{ kind: 'inline', id: 'template-hero', type: hero.key, blockDefinitionRevision: 1,
    fieldGroups: [{ groupKey: group.key, definitionRevision: 1, values: { headline: 'Example' } }] }],
}
const context: FieldsContext = {
  actor: { userId: 'editor', capabilities: ['fields.manage'] },
  authorization: { assert: () => undefined, assertDefinitionMigration: () => ({ policyVersion: 'policy-1' }) },
}
const input = (operationId: string): D1FieldBlockCreateInput => ({
  operationId,
  prepareAuthority: db => [db.prepare(sql`SELECT CASE WHEN EXISTS (SELECT 1 FROM authority WHERE active = 1)
    THEN 1 ELSE json_extract('authority changed', '$') END`)],
})

let worker: Miniflare | undefined
afterEach(async () => { await worker?.dispose(); worker = undefined })

async function fixture() {
  worker = new Miniflare({ modules: true, d1Databases: ['DB'],
    script: 'export default { fetch() { return new Response(null); } }' })
  const db = createD1Client(await worker.getD1Database('DB'))
  const baseline = [
    `CREATE TABLE field_values (id TEXT PRIMARY KEY, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL,
      group_id TEXT NOT NULL, field_key TEXT NOT NULL, ordinal INTEGER NOT NULL, value_text TEXT, value_num REAL,
      value_bool INTEGER, value_date TEXT, ref_type TEXT, ref_id TEXT, ref_meta TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
    'CREATE TABLE field_groups (id TEXT PRIMARY KEY, key TEXT NOT NULL, definition TEXT, created_at TEXT, updated_at TEXT)',
    'CREATE TABLE authority (active INTEGER NOT NULL)',
    'INSERT INTO authority VALUES (1)',
  ]
  for (const statement of [...baseline, ...fieldsRecursiveEavForwardMigrationSql('d1'), ...fieldsRuntimeMigrationSql('d1')]) {
    await db.execute(sql.raw(statement))
  }
  const setup = await prepareCreateFieldGroupD1(db, group, context, {
    operationId: 'group-create', prepareAuthority: db => [db.prepare(sql`SELECT 1`)],
  })
  await db.batch(setup.items)
  return db
}

async function seedHero(db: D1Client) {
  const initial = await prepareCreateFieldBlockD1(db, hero, context, input('hero-create'))
  await db.batch(initial.items)
  return initial.result
}

describe('native Block definition creation', () => {
  it('validates pinned templates and commits one definition, immutable revision, and scoped receipt', async () => {
    const db = await fixture()
    await seedHero(db)
    const creation = await prepareCreateFieldBlockD1(db, section, context, input('section-create'))
    expect((await resolveFieldBlocks(db)).blocks.has(section.key)).toBe(false)
    await db.batch(creation.items)
    expect(creation.result).toMatchObject({ key: 'section', origin: 'db', active: true, version: 1 })
    const registry = await resolveFieldBlocks(db)
    expect(registry.blocks.get(section.key)).toEqual(creation.result)
    expect(await registry.definitions.resolve(section.key, 1)).toMatchObject({ revision: 1, definition: section })
    const replay = await prepareCreateFieldBlockD1(db, section, context, input('section-create'))
    await db.batch(replay.items)
    expect(replay.result).toEqual(creation.result)
    await expect(prepareCreateFieldBlockD1(db, { ...section, title: 'Changed' }, context, input('section-create')))
      .rejects.toMatchObject({ code: 'operation-conflict' })
    const another = { ...context, actor: { ...context.actor!, userId: 'another-editor' } }
    await expect(prepareCreateFieldBlockD1(db, section, another, input('section-create')))
      .rejects.toMatchObject({ code: 'operation-conflict' })
  })

  it('exposes current and immutable Block and group pins only after publication', async () => {
    const db = await fixture()
    await seedHero(db)
    await db.execute(sql`INSERT INTO fields_import_journal (import_id,host_session_id,manifest_hash,plan_hash,state,version,
      next_section,next_offset,payload,created_at,updated_at) VALUES ('staged','unpublished','m','p','staged',1,
      'definitions',0,'{}','2026-12-02','2026-12-02')`)
    await db.execute(sql`UPDATE field_block_definitions SET host_session_id='unpublished' WHERE key=${hero.key}`)
    await db.execute(sql`UPDATE field_block_definition_versions SET host_session_id='unpublished' WHERE block_key=${hero.key}`)
    await db.execute(sql`UPDATE field_group_definitions SET host_session_id='unpublished' WHERE key=${group.key}`)
    await db.execute(sql`UPDATE field_definition_versions SET host_session_id='unpublished' WHERE group_key=${group.key}`)

    const hidden = await resolveFieldBlocks(db)
    expect(hidden.blocks.has(hero.key)).toBe(false)
    expect(hidden.currentRevisions.has(hero.key)).toBe(false)
    expect(await hidden.definitions.resolve(hero.key, 1)).toBeNull()
    expect(await resolveFieldGroups(db, { publishedOnly: true })).toEqual([])
    await expect(resolveFieldDefinitionVersion(db, group.key, 1, { publishedOnly: true }))
      .rejects.toMatchObject({ code: 'definition-not-found' })

    await db.execute(sql`UPDATE fields_import_journal SET state='published' WHERE host_session_id='unpublished'`)
    const visible = await resolveFieldBlocks(db)
    expect(visible.currentRevisions.get(hero.key)).toBe(1)
    expect(await visible.definitions.resolve(hero.key, 1)).toMatchObject({ definition: hero })
    expect(await resolveFieldGroups(db, { publishedOnly: true })).toMatchObject([{ key: group.key, revision: 1 }])
    expect(await resolveFieldDefinitionVersion(db, group.key, 1, { publishedOnly: true }))
      .toMatchObject({ definition: group })
  })

  it('guards field-group, pinned revision and authority drift and rolls back a late failure', async () => {
    const db = await fixture()
    await seedHero(db)
    const creation = await prepareCreateFieldBlockD1(db, section, context, input('section-create'))
    const raced = await prepareCreateFieldBlockD1(db, section, context, input('raced-create'))
    const fail = db.prepare(sql`SELECT json_extract('late failure', '$')`)
    await expect(db.batch([...creation.items, fail])).rejects.toSatisfy(isD1BatchError)
    expect((await resolveFieldBlocks(db)).blocks.has(section.key)).toBe(false)
    expect(await db.execute(sql`SELECT operation_id FROM fields_operation_receipts WHERE operation_id = 'section-create'`)).toEqual([])

    await db.execute(sql`UPDATE field_group_definitions SET active = 0 WHERE key = ${group.key}`)
    await expect(db.batch(creation.items)).rejects.toSatisfy(isD1BatchError)
    await db.execute(sql`UPDATE field_group_definitions SET active = 1 WHERE key = ${group.key}`)
    await db.execute(sql`UPDATE field_block_definition_versions SET definition = definition || ' ' WHERE block_key = ${hero.key}`)
    await expect(db.batch(creation.items)).rejects.toSatisfy(isD1BatchError)
    await db.execute(sql`UPDATE field_block_definition_versions SET definition = trim(definition) WHERE block_key = ${hero.key}`)
    await db.execute(sql`UPDATE authority SET active = 0`)
    await expect(db.batch(creation.items)).rejects.toSatisfy(isD1BatchError)
    await db.execute(sql`UPDATE authority SET active = 1`)
    await db.batch(creation.items)
    await expect(db.batch(raced.items)).rejects.toSatisfy(isD1BatchError)
  })

  it('authorizes before store reads and rejects code ownership, missing groups and invalid templates', async () => {
    const db = await fixture()
    const read = vi.fn()
    const observed = { execute<Row extends Record<string, unknown>>(query: SQLWrapper) { read(query); return db.execute<Row>(query) }, prepare: db.prepare }
    const denied: FieldsContext = { ...context, authorization: { ...context.authorization!, assert: () => { throw new Error('denied') } } }
    await expect(prepareCreateFieldBlockD1(observed, hero, denied, input('denied-create'))).rejects.toMatchObject({ code: 'access-denied' })
    await expect(prepareCreateFieldBlockD1(observed, hero, context, { ...input('code-create'), codeBlocks: [defineFieldBlock(hero)] }))
      .rejects.toMatchObject({ code: 'validation', detail: expect.stringContaining('owned by code') })
    expect(read).not.toHaveBeenCalled()
    await expect(prepareCreateFieldBlockD1(db, { ...hero, fieldGroupKeys: ['missing'] }, context, input('bad-group')))
      .rejects.toMatchObject({ code: 'validation', detail: expect.stringContaining('missing or inactive field group') })
    await expect(prepareCreateFieldBlockD1(db, section, context, input('bad-template')))
      .rejects.toMatchObject({ code: 'validation', detail: expect.stringContaining('template references missing') })
  })
})

function blockContent(type = hero.key, value: unknown = 'Stored') {
  return JSON.stringify({ version: 1, roots: [{ kind: 'inline', id: 'body', type, blockDefinitionRevision: 1,
    fieldGroups: [{ groupKey: group.key, definitionRevision: 1, values: { headline: value } }] }] })
}

async function seedBlockDocuments(db: D1Client) {
  const stamp = '2026-12-02T05:00:00.000Z'
  await db.execute(sql`INSERT INTO field_block_documents (entity_type, entity_id, version, document, definition_versions,
    parent_revision_id, updated_by, updated_at) VALUES
    ('content', 'entry', 1, ${blockContent()}, '{}', 'parent', 'editor', ${stamp}),
    ('content', 'unrelated', 1, ${blockContent('other', { kind: 'inline', type: hero.key })}, '{}', 'parent-other', 'editor', ${stamp})`)
  await db.execute(sql`INSERT INTO field_reusable_blocks (id, version, document, definition_versions, updated_by, updated_at)
    VALUES ('reusable', 1, ${blockContent()}, '{}', 'editor', ${stamp})`)
  await db.execute(sql`INSERT INTO field_revisions (id, entity_type, entity_id, parent_revision_id, kind, definition_versions,
    "values", block_document, created_at, created_by, source_version) VALUES
    ('field-revision', 'content', 'entry', 'parent', 'revision', '{}', '{}', ${blockContent()}, ${stamp}, 'editor', 'v1')`)
}

describe('native compatible Block changes', () => {
  const strategy = { kind: 'reject' } as const
  const options = { prepareAuthority: input('authority').prepareAuthority }
  const command = { key: hero.key, expectedVersion: 1, patch: { title: 'Updated hero' }, strategy }

  it('advances the definition while preserving document bytes and earlier exact receipts', async () => {
    const db = await fixture()
    const original = await seedHero(db)
    await seedBlockDocuments(db)
    const capture = () => Promise.all([
      db.execute(sql`SELECT * FROM field_block_documents WHERE entity_id = 'entry'`),
      db.execute(sql`SELECT * FROM field_reusable_blocks`),
      db.execute(sql`SELECT * FROM field_revisions`),
    ])
    const before = await capture()
    const migration = vi.fn(() => ({ policyVersion: 'policy-1' }))
    const scoped = { ...context, authorization: { ...context.authorization!, assertDefinitionMigration: migration } }
    const impact = await previewFieldBlockChangeD1(db, scoped, command)
    expect(impact).toMatchObject({ affectedDocuments: 3, affectedDefinitionVersions: 1, incompatibilities: [] })
    expect(migration).toHaveBeenCalledWith(scoped.actor, ['content', 'reusableBlock'])
    const apply = { impactToken: impact.token, operationId: 'update-hero', strategy }
    const prepared = await prepareApplyFieldBlockChangeD1(db, scoped, apply, options)
    const raced = await prepareApplyFieldBlockChangeD1(db, scoped, { ...apply, operationId: 'raced-update' }, options)
    await db.execute(sql`UPDATE field_block_documents SET document = ${blockContent('other', 'Unrelated changed')} WHERE entity_id = 'unrelated'`)
    await db.batch(prepared.items)
    await expect(db.batch(raced.items)).rejects.toSatisfy(isD1BatchError)
    expect(prepared.result).toMatchObject({ title: 'Updated hero', version: 2 })
    expect(await capture()).toEqual(before)
    const createReplay = await prepareCreateFieldBlockD1(db, hero, context, input('hero-create'))
    const updateReplay = await prepareApplyFieldBlockChangeD1(db, scoped, apply, options)
    await db.batch(createReplay.items)
    await db.batch(updateReplay.items)
    expect(createReplay.result).toEqual(original)
    expect(updateReplay.result).toEqual(prepared.result)
    const noChange = await previewFieldBlockChangeD1(db, scoped, { ...command, expectedVersion: 2 })
    const noChangeApply = await prepareApplyFieldBlockChangeD1(db, scoped,
      { impactToken: noChange.token, operationId: 'no-change', strategy }, options)
    await db.batch(noChangeApply.items)
    expect(noChangeApply.result).toMatchObject({ version: 3, title: 'Updated hero' })
    expect(await db.execute(sql`SELECT revision FROM field_block_definition_versions ORDER BY revision`))
      .toEqual([{ revision: 1 }, { revision: 2 }])
  })

  it('rejects changed corpus membership, narrowing and policy changes without partial effects', async () => {
    const db = await fixture()
    await seedHero(db)
    await seedBlockDocuments(db)
    const narrower = await previewFieldBlockChangeD1(db, context, { ...command, patch: { supports: { multiple: false } } })
    expect(narrower.incompatibilities).toContain('multiple support narrowed while documents remain')
    await expect(prepareApplyFieldBlockChangeD1(db, context, { impactToken: narrower.token, operationId: 'narrow', strategy }, options))
      .rejects.toMatchObject({ code: 'validation', detail: expect.stringContaining('multiple support') })
    const impact = await previewFieldBlockChangeD1(db, context, command)
    const apply = { impactToken: impact.token, operationId: 'stable-apply', strategy }
    const changedPolicy: FieldsContext = { ...context, authorization: { ...context.authorization!,
      assertDefinitionMigration: () => ({ policyVersion: 'policy-2' }) } }
    await expect(prepareApplyFieldBlockChangeD1(db, changedPolicy, apply, options)).rejects.toMatchObject({ code: 'corpus-drift' })
    await db.execute(sql`UPDATE field_group_definitions SET current_revision = 2 WHERE key = ${group.key}`)
    await expect(prepareApplyFieldBlockChangeD1(db, context, apply, options)).rejects.toMatchObject({ code: 'corpus-drift' })
    await db.execute(sql`UPDATE field_group_definitions SET current_revision = 1 WHERE key = ${group.key}`)
    const prepared = await prepareApplyFieldBlockChangeD1(db, context, apply, options)
    await db.execute(sql`UPDATE field_block_documents SET document = ${blockContent()} WHERE entity_id = 'unrelated'`)
    await expect(db.batch(prepared.items)).rejects.toSatisfy(isD1BatchError)
    await expect(prepareApplyFieldBlockChangeD1(db, context, apply, options)).rejects.toMatchObject({ code: 'corpus-drift' })
    await db.execute(sql`UPDATE field_block_documents SET document = ${blockContent('other')} WHERE entity_id = 'unrelated'`)
    const failure = db.prepare(sql`SELECT json_extract('late failure', '$')`)
    await expect(db.batch([...prepared.items, failure])).rejects.toSatisfy(isD1BatchError)
    expect((await resolveFieldBlocks(db)).blocks.get(hero.key)).toMatchObject({ version: 1 })
    expect(await db.execute(sql`SELECT revision FROM field_block_definition_versions ORDER BY revision`)).toEqual([{ revision: 1 }])
  })

  it('binds the deactivation strategy and retains current, reusable and historical references', async () => {
    const db = await fixture()
    await seedHero(db)
    await seedBlockDocuments(db)
    const deactivate = { key: hero.key, expectedVersion: 1, deactivate: true, strategy }
    const rejected = await previewFieldBlockChangeD1(db, context, deactivate)
    expect(rejected.incompatibilities).toEqual(['affected documents require an explicit retaining, mapping, or purge strategy'])
    const rejectApply = { impactToken: rejected.token, strategy, operationId: 'reject-deactivate' }
    await expect(prepareApplyFieldBlockChangeD1(db, context, rejectApply, options))
      .rejects.toMatchObject({ code: 'validation', detail: expect.stringContaining('affected documents') })
    const retain = { kind: 'retainUnknown' } as const
    await expect(prepareApplyFieldBlockChangeD1(db, context, { ...rejectApply, strategy: retain }, options))
      .rejects.toMatchObject({ code: 'operation-conflict' })

    const impact = await previewFieldBlockChangeD1(db, context, { ...deactivate, strategy: retain })
    expect(impact).toMatchObject({ affectedDocuments: 3, affectedDefinitionVersions: 1, incompatibilities: [] })
    const apply = { impactToken: impact.token, operationId: 'retain-deactivated', strategy: retain }
    const prepared = await prepareApplyFieldBlockChangeD1(db, context, apply, options)
    await db.batch(prepared.items)
    expect(prepared.result).toMatchObject({ key: hero.key, active: false, version: 2 })
    const registry = await resolveFieldBlocks(db)
    expect(registry.blocks.get(hero.key)).toEqual(prepared.result)
    expect(registry.currentRevisions.get(hero.key)).toBe(1)
    expect(await registry.definitions.resolve(hero.key, 1)).toMatchObject({ definition: hero })
    expect(await db.execute(sql`SELECT document FROM field_block_documents WHERE entity_id = 'entry'`)).toEqual([{ document: blockContent() }])
    expect(await db.execute(sql`SELECT document FROM field_reusable_blocks`)).toEqual([{ document: blockContent() }])
    expect(await db.execute(sql`SELECT block_document FROM field_revisions`)).toEqual([{ block_document: blockContent() }])
    const replay = await prepareApplyFieldBlockChangeD1(db, context, apply, options)
    await db.batch(replay.items)
    expect(replay.result).toEqual(prepared.result)
  })

  it('rewrites current and reusable documents against the reviewed replacement revision and keeps history intact', async () => {
    const db = await fixture()
    await seedHero(db)
    const card = { ...hero, key: 'card', title: 'Card' }
    const created = await prepareCreateFieldBlockD1(db, card, context, input('card-create'))
    await db.batch(created.items)
    await seedBlockDocuments(db)
    const mapping = { kind: 'mapDefinition', replacementKey: card.key } as const
    const request = { key: hero.key, expectedVersion: 1, deactivate: true, strategy: mapping }
    const self = await previewFieldBlockChangeD1(db, context, { ...request, strategy: { ...mapping, replacementKey: hero.key } })
    expect(self.incompatibilities).toContain('replacement block must differ from the source')
    const impact = await previewFieldBlockChangeD1(db, context, request)
    expect(impact).toMatchObject({ affectedDocuments: 3, incompatibilities: [] })
    const apply = { impactToken: impact.token, operationId: 'map-hero', strategy: mapping }
    const candidate = await prepareApplyFieldBlockChangeD1(db, context, apply, options)

    await db.execute(sql`UPDATE field_block_definition_versions SET definition = definition || ' ' WHERE block_key = ${card.key}`)
    await expect(db.batch(candidate.items)).rejects.toSatisfy(isD1BatchError)
    await db.execute(sql`UPDATE field_block_definition_versions SET definition = trim(definition) WHERE block_key = ${card.key}`)
    await expect(db.batch([...candidate.items, db.prepare(sql`SELECT json_extract('late mapping failure', '$')`)])).rejects.toSatisfy(isD1BatchError)
    expect(await db.execute(sql`SELECT version FROM field_block_documents WHERE entity_id = 'entry'`)).toEqual([{ version: 1 }])

    const committed = await prepareApplyFieldBlockChangeD1(db, context, apply, options)
    await db.batch(committed.items)
    expect(committed.result).toMatchObject({ key: hero.key, active: false, version: 2 })
    const durable = { version: 2, document: blockContent(card.key), pins: JSON.stringify({ 'block:card': 1 }) }
    const current = sql`SELECT version, document, definition_versions AS pins FROM field_block_documents WHERE entity_id = 'entry'`
    expect(await db.execute(current)).toEqual([durable])
    expect(await db.execute(sql`SELECT version, document, definition_versions AS pins FROM field_reusable_blocks`)).toEqual([durable])
    expect(await db.execute(sql`SELECT block_document FROM field_revisions`)).toEqual([{ block_document: blockContent() }])
    const replay = await prepareApplyFieldBlockChangeD1(db, context, apply, options)
    await db.batch(replay.items)
    expect(replay.result).toEqual(committed.result)
    expect(await db.execute(current)).toEqual([durable])
  })

  it('fences a complete Block purge and restores immutable pins, an autosave and reusable metadata', async () => {
    const db = await fixture()
    await seedHero(db)
    await seedBlockDocuments(db)
    await db.execute(sql`UPDATE field_revisions SET kind='autosave',parent_autosave_id='draft',retention_class='draft' WHERE id='field-revision'`)
    await db.execute(sql`UPDATE field_reusable_blocks SET version=3,deleted_at='2026-12-02T05:00:00.000Z' WHERE id='reusable'`)
    await db.execute(sql`CREATE TABLE immutable_backup (id TEXT PRIMARY KEY, payload TEXT NOT NULL)`)
    await db.execute(sql`CREATE TABLE backup_effects (kind TEXT PRIMARY KEY)`)
    const strategy = { kind: 'purgeWithBackup', backupId: 'hero-backup' } as const
    const request = { key: hero.key, expectedVersion: 1, delete: true, strategy }
    const forbidden: FieldsContext = { ...context, authorization: { ...context.authorization!,
      assert(_actor: Actor, action: FieldsAction, ref: EntityRef) {
        if (action === 'delete' && ref.entityId === 'entry') throw new Error('unavailable')
      },
    } }
    await expect(previewFieldBlockChangeD1(db, forbidden, request)).rejects.toMatchObject({ code: 'access-denied' })
    const linking = JSON.stringify({ version: 1, roots: [{ kind: 'reusable', id: 'retained-ref', reusableId: 'reusable' }] })
    await db.execute(sql`UPDATE field_block_documents SET document=${linking} WHERE entity_id='unrelated'`)
    await expect(previewFieldBlockChangeD1(db, context, request)).rejects.toMatchObject({ code: 'corpus-drift' })
    await db.execute(sql`UPDATE field_block_documents SET document=${blockContent('other')} WHERE entity_id='unrelated'`)
    await db.execute(sql`INSERT INTO fields_import_journal (import_id,host_session_id,manifest_hash,plan_hash,state,version,
      next_section,next_offset,payload,created_at,updated_at) VALUES ('finished','other-session','m','p','published',1,
      'definitions',0,'{}','2026-12-02','2026-12-02')`)
    await db.execute(sql`UPDATE field_revisions SET host_session_id='unpublished-session' WHERE id='field-revision'`)
    await expect(previewFieldBlockChangeD1(db, context, request)).rejects.toMatchObject({ code: 'corpus-drift' })
    await db.execute(sql`UPDATE field_revisions SET host_session_id=NULL WHERE id='field-revision'`)
    const impact = await previewFieldBlockChangeD1(db, context, request)
    expect(impact).toMatchObject({ affectedDocuments: 3, affectedDefinitionVersions: 1, incompatibilities: [] })
    const payload = await exportFieldBlockBackupD1(db, hero.key, context)
    expect(payload.revisions).toMatchObject([{ id: 'field-revision', kind: 'autosave', parentAutosaveId: 'draft', retentionClass: 'draft' }])
    expect(payload.reusableBlocks).toMatchObject([{ id: 'reusable', native: { version: 3 }, deletedAt: '2026-12-02T05:00:00.000Z' }])
    const serialized = JSON.stringify(payload)
    await db.execute(sql`INSERT INTO immutable_backup VALUES (${strategy.backupId},${serialized})`)
    const counts = { documents: 3, definitionVersions: 1 }
    const manifest: FieldsBackupManifest = { id: strategy.backupId, immutable: true, byteCount: new TextEncoder().encode(serialized).byteLength,
      corpusVersion: impact.documentCorpusVersion, corpusHash: impact.documentCorpusHash, itemCounts: counts,
      scopeHash: await canonicalFieldsMigrationHash({ definitionKind: 'block', definitionKey: hero.key, strategy,
        authorizationPolicyVersion: impact.authorizationPolicyVersion, corpusVersion: impact.documentCorpusVersion,
        corpusHash: impact.documentCorpusHash, previewToken: impact.token, affectedCounts: counts }) }
    const destructive: D1FieldBlockChangeInput = { ...options, purgeEffects: {
      async prepareBackup(prepare, verified) {
        expect(verified.payload).toEqual(payload)
        return { manifest, items: [prepare.prepare(sql`SELECT CASE WHEN EXISTS (SELECT 1 FROM immutable_backup
          WHERE id=${verified.backupId} AND payload=${serialized}) THEN 1 ELSE json_extract('backup drift','$') END`)] }
      },
      prepareAudit: prepare => [prepare.prepare(sql`INSERT INTO backup_effects VALUES ('purge-audit')`)],
      prepareOutbox: prepare => [prepare.prepare(sql`INSERT INTO backup_effects VALUES ('purge-outbox')`)],
    } }
    const change = { impactToken: impact.token, strategy, operationId: 'purge-hero' }
    let reads = 0
    const metered = { execute<Row extends Record<string, unknown>>(statement: SQLWrapper) { reads += 1; return db.execute<Row>(statement) },
      prepare: db.prepare.bind(db) }
    const prepared = await prepareApplyFieldBlockChangeD1(metered, context, change, destructive)
    expect(reads + prepared.items.length + 5).toBeLessThanOrEqual(50)
    await db.execute(sql`UPDATE immutable_backup SET payload='{}'`)
    await expect(db.batch(prepared.items)).rejects.toSatisfy(isD1BatchError)
    await db.execute(sql`UPDATE immutable_backup SET payload=${serialized}`)
    await expect(db.batch([...prepared.items, db.prepare(sql`SELECT json_extract('late purge failure','$')`)])).rejects.toSatisfy(isD1BatchError)
    expect(await db.execute(sql`SELECT * FROM backup_effects`)).toEqual([])
    await db.batch(prepared.items)
    expect(prepared.result).toBeNull()
    expect(await db.execute(sql`SELECT revision FROM field_block_definition_versions WHERE block_key=${hero.key}`)).toEqual([])
    const retry = await prepareApplyFieldBlockChangeD1(db, context, change, destructive)
    await db.batch(retry.items)
    expect(retry.result).toBeNull()

    const recovery = {
      operationId: 'restore-hero',
      prepareAuthority: (prepare: Pick<D1Client, 'prepare'>) => options.prepareAuthority(prepare, hero.key, { definition: hero, entityTypes: [] }),
      async readBackup(reader: Pick<D1Client, 'execute'>, _blockKey: string, id: string) {
        const [row] = await reader.execute<{ payload: string }>(sql`SELECT payload FROM immutable_backup WHERE id=${id}`)
        return { manifest, payload: JSON.parse(row!.payload) as FieldStorageValue }
      },
      prepareAudit: (prepare: Pick<D1Client,'prepare'>) => [prepare.prepare(sql`INSERT INTO backup_effects VALUES ('restore-audit')`)],
      prepareOutbox: (prepare: Pick<D1Client,'prepare'>) => [prepare.prepare(sql`INSERT INTO backup_effects VALUES ('restore-outbox')`)],
    }
    const reviewed = await previewFieldBlockBackupRestoreD1(db, hero.key, strategy.backupId, context, recovery)
    const prepareRestore = () => prepareRestoreFieldBlockBackupD1(metered, hero.key, strategy.backupId, reviewed.destinationCorpusHash, context, recovery)
    reads = 0
    const restored = await prepareRestore()
    expect(reads + restored.items.length + 5).toBeLessThanOrEqual(50)
    await db.execute(sql`UPDATE authority SET active=0`)
    await expect(db.batch(restored.items)).rejects.toSatisfy(isD1BatchError)
    await db.execute(sql`UPDATE authority SET active=1`)
    await db.batch(restored.items)
    const restoredAgain = await prepareRestore()
    await db.batch(restoredAgain.items)
    expect(restoredAgain.result).toEqual(restored.result)
    expect(await db.execute(sql`SELECT revision FROM field_block_definition_versions WHERE block_key=${hero.key} ORDER BY revision`)).toEqual([{ revision: 1 }, { revision: 2 }])
    expect(await db.execute(sql`SELECT kind,parent_autosave_id FROM field_revisions WHERE id='field-revision'`)).toEqual([{ kind: 'autosave', parent_autosave_id: 'draft' }])
    expect(await db.execute(sql`SELECT version,deleted_at FROM field_reusable_blocks WHERE id='reusable'`)).toEqual([{ version: 3, deleted_at: '2026-12-02T05:00:00.000Z' }])
    expect(await db.execute(sql`SELECT * FROM backup_effects`)).toHaveLength(4)
  })
})
