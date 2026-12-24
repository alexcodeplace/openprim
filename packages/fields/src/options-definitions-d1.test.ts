import { createD1Client, isD1BatchError, type D1Client } from '@openprim/db/sqlite/d1'
import { sql, type SQLWrapper } from 'drizzle-orm'
import { Miniflare } from 'miniflare'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  defineOptionsPage,
  resolveOptionsPages,
  type FieldsBackupManifest,
  type FieldsBackupSnapshot,
  type FieldsContext,
  type OptionsPageDefinition,
} from './index.js'
import { exportOptionsPageBackup } from './export.js'
import {
  prepareApplyOptionsPageDeactivationD1,
  prepareCreateOptionsPageD1,
  prepareUpdateOptionsPageD1,
  previewOptionsPageDeactivationD1,
  type D1OptionsPageDeactivationInput,
  type D1OptionsPageMutationInput,
} from './options.js'
import { prepareRestoreOptionsPageBackupD1, previewOptionsPageBackupRestoreD1, type D1OptionsPageBackupRestoreInput } from './definition-lifecycle.js'
import { fieldsRequestHash } from './definition-lifecycle.js'
import { fieldsRecursiveEavForwardMigrationSql } from './migrations/recursive-eav.js'
import { fieldsRuntimeMigrationSql } from './revisions.js'

const definition: OptionsPageDefinition = {
  key: 'site', title: 'Site', position: 10,
  readCapability: 'options.read', writeCapability: 'options.write', manageCapability: 'options.manage',
}
const context: FieldsContext = {
  actor: { userId: 'administrator', capabilities: ['options.manage'] },
  authorization: { assert: () => undefined, assertDefinitionMigration: () => ({ policyVersion: 'v1' }) },
}
const input = (operationId: string): D1OptionsPageMutationInput => ({
  operationId,
  prepareAuthority: async db => [db.prepare(sql`SELECT CASE WHEN EXISTS (SELECT 1 FROM authority WHERE active = 1)
    THEN 1 ELSE json_extract('authority changed', '$') END`)],
})

let worker: Miniflare | undefined
afterEach(async () => { await worker?.dispose(); worker = undefined })

async function fixture() {
  worker = new Miniflare({
    modules: true, d1Databases: ['DB'],
    script: 'export default { fetch() { return new Response(null); } }',
  })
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
  return db
}

async function seed(db: D1Client) {
  const created = await prepareCreateOptionsPageD1(db, definition, context, input('create-site'))
  await db.batch(created.items)
  return created.result
}

async function seedOptionsValues(db: D1Client) {
  const stamp = '2026-12-02T05:00:00.000Z'
  await db.execute(sql`INSERT INTO field_value_nodes (node_id, entity_type, entity_id, group_key, definition_revision,
    field_key, path, node_kind, ordinal, value_text, created_at, updated_at) VALUES
    ('site-value', 'options', 'site', 'fields', 1, 'title', '/title', 'leaf', 0, 'Stored', ${stamp}, ${stamp}),
    ('other-value', 'options', 'other', 'fields', 1, 'title', '/title', 'leaf', 0, 'Other', ${stamp}, ${stamp})`)
  await db.execute(sql`INSERT INTO field_revisions (id, entity_type, entity_id, parent_revision_id, kind, definition_versions,
    "values", created_at, created_by, source_version) VALUES
    ('site-history', 'options', 'site', 'parent-1', 'revision', '{}', '{}', ${stamp}, 'administrator', 'v1'),
    ('other-history', 'options', 'other', 'parent-2', 'revision', '{}', '{}', ${stamp}, 'administrator', 'v1')`)
}

describe('native Options Page definitions', () => {
  it('atomically creates and updates immutable revisions and replays the recorded page after later edits', async () => {
    const db = await fixture()
    const created = await seed(db)
    const update = await prepareUpdateOptionsPageD1(db, 'site', { title: 'Updated' }, 1, context, input('update-site'))
    expect(await resolveOptionsPages(db)).toEqual([created])
    await db.batch(update.items)
    expect(update.result).toMatchObject({ title: 'Updated', version: 2, active: true })
    const noOp = await prepareUpdateOptionsPageD1(db, 'site', { title: 'Updated' }, 2, context, input('no-change'))
    await db.batch(noOp.items)
    expect(noOp.result).toEqual(update.result)
    const after = await prepareUpdateOptionsPageD1(db, 'site', { title: 'Later' }, 2, context, input('later-edit'))
    await db.batch(after.items)
    const replays = await Promise.all([
      prepareCreateOptionsPageD1(db, definition, context, input('create-site')),
      prepareUpdateOptionsPageD1(db, 'site', { title: 'Updated' }, 1, context, input('update-site')),
      prepareUpdateOptionsPageD1(db, 'site', { title: 'Updated' }, 2, context, input('no-change')),
    ])
    for (const replay of replays) await db.batch(replay.items)
    expect(replays.map(replay => replay.result)).toEqual([created, update.result, noOp.result])
    expect(await db.execute(sql`SELECT revision FROM field_options_definition_versions ORDER BY revision`))
      .toEqual([{ revision: 1 }, { revision: 2 }, { revision: 3 }])
    expect(await resolveOptionsPages(db)).toEqual([after.result])
    await expect(prepareUpdateOptionsPageD1(db, 'site', { title: 'Altered' }, 1, context, input('update-site')))
      .rejects.toMatchObject({ code: 'operation-conflict' })
    await expect(prepareUpdateOptionsPageD1(db, 'site', { title: 'Altered' }, 1, context, input('old-version')))
      .rejects.toMatchObject({ code: 'stale-version' })
    const another = { ...context, actor: { ...context.actor!, userId: 'another-admin' } }
    await expect(prepareCreateOptionsPageD1(db, definition, another, input('create-site')))
      .rejects.toMatchObject({ code: 'operation-conflict' })
  })

  it('validates the effective hierarchy and refuses immutable keys and invalid boundary input', async () => {
    const db = await fixture()
    await seed(db)
    const child = { ...definition, key: 'details', title: 'Details', parentKey: 'site' }
    const planned = await prepareCreateOptionsPageD1(db, child, context, input('child-site'))
    await db.batch(planned.items)
    await expect(prepareUpdateOptionsPageD1(db, 'site', { parentKey: 'details' }, 1, context, input('cycle')))
      .rejects.toMatchObject({ code: 'validation', detail: expect.stringContaining('cycle') })
    await expect(prepareCreateOptionsPageD1(db, { ...child, key: 'duplicate' }, context, input('duplicate-position')))
      .rejects.toMatchObject({ code: 'validation', detail: expect.stringContaining('sibling') })
    await expect(prepareUpdateOptionsPageD1(db, 'details', { parentKey: 'missing' }, 1, context, input('missing-parent')))
      .rejects.toMatchObject({ code: 'validation', detail: expect.stringContaining('parent') })
    const codePage = defineOptionsPage(definition)
    await expect(prepareCreateOptionsPageD1(db, definition, context, { ...input('code'), codePages: [codePage] }))
      .rejects.toMatchObject({ code: 'validation', detail: expect.stringContaining('owned by code') })
    await expect(prepareUpdateOptionsPageD1(db, 'site', {}, 1, context, { ...input('code-edit'), codePages: [codePage] }))
      .rejects.toMatchObject({ code: 'validation', detail: expect.stringContaining('owned by code') })
    const attemptedRename = { key: 'new-key', title: 'Edited' }
    await expect(prepareUpdateOptionsPageD1(db, 'site', attemptedRename, 1, context, input('rename')))
      .rejects.toMatchObject({ code: 'validation', field: 'key' })
    const invalidFlags = { ...definition, autoload: 'yes' } as unknown as OptionsPageDefinition
    await expect(prepareCreateOptionsPageD1(db, invalidFlags, context, input('invalid-flag')))
      .rejects.toMatchObject({ code: 'validation', field: 'autoload' })
    const moved = await prepareUpdateOptionsPageD1(db, 'details', { parentKey: undefined, position: 20 }, 1, context, input('move-root'))
    await db.batch(moved.items)
    expect(moved.result).not.toHaveProperty('parentKey')
    expect((await resolveOptionsPages(db)).find(page => page.key === 'details')).toEqual(moved.result)
    await expect(prepareUpdateOptionsPageD1(db, 'details', { position: 20 }, 1, context, input('move-root')))
      .rejects.toMatchObject({ code: 'operation-conflict' })
  })

  it('checks authority before store reads and current page capability before replay', async () => {
    const db = await fixture()
    await seed(db)
    const reads = vi.fn()
    const observed = {
      execute<Row extends Record<string, unknown>>(query: SQLWrapper) { reads(query); return db.execute<Row>(query) },
      prepare: db.prepare,
    }
    const denied: FieldsContext = { ...context, authorization: { ...context.authorization!, assert: () => { throw new Error('denied') } } }
    await expect(prepareCreateOptionsPageD1(observed, definition, denied, input('denied-create')))
      .rejects.toMatchObject({ code: 'access-denied' })
    await expect(prepareUpdateOptionsPageD1(observed, 'site', {}, 1, denied, input('denied-update')))
      .rejects.toMatchObject({ code: 'access-denied' })
    await expect(prepareUpdateOptionsPageD1(observed, 'site', {}, 1, context, { ...input('missing'), prepareAuthority: () => [] }))
      .rejects.toMatchObject({ code: 'capability-unavailable' })
    expect(reads).not.toHaveBeenCalled()
    const transferred = await prepareUpdateOptionsPageD1(db, 'site', { manageCapability: 'options.other' }, 1, context, input('transfer'))
    await db.batch(transferred.items)
    reads.mockClear()
    await expect(prepareCreateOptionsPageD1(observed, definition, context, input('create-site')))
      .rejects.toMatchObject({ code: 'access-denied' })
    expect(reads).toHaveBeenCalledTimes(1)
  })

  it('guards interleaved hierarchy, current revision and receipt changes and rolls back late failure', async () => {
    const db = await fixture()
    const left = await prepareCreateOptionsPageD1(db, definition, context, input('create-site'))
    const raced = await prepareCreateOptionsPageD1(db, { ...definition, key: 'rival' }, context, input('rival-site'))
    const failure = db.prepare(sql`SELECT json_extract('late failure', '$')`)
    await expect(db.batch([...left.items, failure])).rejects.toSatisfy(isD1BatchError)
    expect(await resolveOptionsPages(db)).toEqual([])
    expect(await db.execute(sql`SELECT operation_id FROM fields_operation_receipts`)).toEqual([])
    await db.batch(left.items)
    await expect(db.batch(raced.items)).rejects.toSatisfy(isD1BatchError)

    const changed = await prepareUpdateOptionsPageD1(db, 'site', { title: 'Changed' }, 1, context, input('update-site'))
    await expect(db.batch([...changed.items, failure])).rejects.toSatisfy(isD1BatchError)
    expect(await db.execute(sql`SELECT revision FROM field_options_definition_versions`)).toEqual([{ revision: 1 }])
    await db.execute(sql`UPDATE field_options_definition_versions SET definition = definition || ' ' WHERE options_key = 'site'`)
    await expect(db.batch(changed.items)).rejects.toSatisfy(isD1BatchError)
    await db.execute(sql`UPDATE field_options_definition_versions SET definition = trim(definition) WHERE options_key = 'site'`)
    await db.batch(changed.items)

    const replay = await prepareCreateOptionsPageD1(db, definition, context, input('create-site'))
    await db.execute(sql`UPDATE fields_operation_receipts SET result = result || ' ' WHERE operation_id = 'create-site'`)
    await expect(db.batch(replay.items)).rejects.toSatisfy(isD1BatchError)
    const refreshed = await prepareCreateOptionsPageD1(db, definition, context, input('create-site'))
    await db.execute(sql`UPDATE authority SET active = 0`)
    await expect(db.batch(refreshed.items)).rejects.toSatisfy(isD1BatchError)
    expect(await resolveOptionsPages(db)).toEqual([changed.result])
  })

  it('keeps unpublished options definitions out of hierarchy validation and fences publication drift', async () => {
    const db = await fixture()
    const stamp = '2026-12-02T05:00:00.000Z'
    const imported = { ...definition, key: 'imported' }
    const hash = await fieldsRequestHash(imported)
    await db.execute(sql`INSERT INTO fields_import_journal (import_id, host_session_id, manifest_hash, plan_hash, state,
      created_at, updated_at) VALUES ('options-import', 'session', 'manifest', 'plan', 'staged', ${stamp}, ${stamp})`)
    await db.execute(sql`INSERT INTO field_options_definitions (key, origin, version, active, current_revision, canonical_hash,
      definition, host_session_id, created_at, updated_at)
      VALUES (${imported.key}, 'import', 1, true, 1, ${hash}, ${JSON.stringify(imported)}, 'session', ${stamp}, ${stamp})`)
    await expect(prepareCreateOptionsPageD1(db, { ...definition, parentKey: imported.key }, context, input('hidden-parent')))
      .rejects.toMatchObject({ code: 'validation', detail: expect.stringContaining('parent') })
    await expect(prepareUpdateOptionsPageD1(db, imported.key, {}, 1, context, input('hidden-edit')))
      .rejects.toMatchObject({ code: 'not-found' })
    const pending = await prepareCreateOptionsPageD1(db, definition, context, input('create-site'))
    await db.execute(sql`UPDATE fields_import_journal SET state = 'published' WHERE import_id = 'options-import'`)
    await expect(db.batch(pending.items)).rejects.toSatisfy(isD1BatchError)
    await expect(prepareCreateOptionsPageD1(db, definition, context, input('create-site')))
      .rejects.toMatchObject({ code: 'validation', detail: expect.stringContaining('sibling') })
  })
})

describe('native Options Page deactivation', () => {
  it('protects the effective hierarchy, fences value drift, and retains the corpus on deactivation and replay', async () => {
    const db = await fixture()
    await seed(db)
    await seedOptionsValues(db)
    const codeChild = defineOptionsPage({ ...definition, key: 'code_child', parentKey: 'site' })
    await expect(previewOptionsPageDeactivationD1(db, 'site', 1, context, { codePages: [codeChild] }))
      .rejects.toMatchObject({ code: 'validation', detail: expect.stringContaining('parent') })
    const before = await previewOptionsPageDeactivationD1(db, 'site', 1, context)
    expect(before.affectedCounts).toEqual({ values: 1, revisions: 1 })
    const bound = await prepareApplyOptionsPageDeactivationD1(db, 'site', before.token, { kind: 'retain' }, context, input('retain'))
    await db.execute(sql`UPDATE field_value_nodes SET value_text = 'Changed after preview' WHERE node_id = 'site-value'`)
    await expect(db.batch(bound.items)).rejects.toSatisfy(isD1BatchError)
    await expect(prepareApplyOptionsPageDeactivationD1(db, 'site', before.token, { kind: 'retain' }, context, input('retain')))
      .rejects.toMatchObject({ code: 'corpus-drift' })
    const impact = await previewOptionsPageDeactivationD1(db, 'site', 1, context)
    const changedPolicy: FieldsContext = { ...context, authorization: { ...context.authorization!,
      assertDefinitionMigration: () => ({ policyVersion: 'v2' }) } }
    await expect(prepareApplyOptionsPageDeactivationD1(db, 'site', impact.token, { kind: 'retain' }, changedPolicy, input('retain')))
      .rejects.toMatchObject({ code: 'corpus-drift' })
    const ready = await prepareApplyOptionsPageDeactivationD1(db, 'site', impact.token, { kind: 'retain' }, context, input('retain'))
    const raced = await prepareApplyOptionsPageDeactivationD1(db, 'site', impact.token, { kind: 'retain' }, context, input('raced-retain'))
    await db.batch(ready.items)
    await expect(db.batch(raced.items)).rejects.toSatisfy(isD1BatchError)
    expect(ready.result).toMatchObject({ version: 2, active: false })
    expect(await db.execute(sql`SELECT node_id FROM field_value_nodes ORDER BY node_id`)).toEqual([{ node_id: 'other-value' }, { node_id: 'site-value' }])
    expect(await db.execute(sql`SELECT id FROM field_revisions ORDER BY id`)).toEqual([{ id: 'other-history' }, { id: 'site-history' }])
    const replay = await prepareApplyOptionsPageDeactivationD1(db, 'site', impact.token, { kind: 'retain' }, context, input('retain'))
    await db.batch(replay.items)
    expect(replay.result).toEqual(ready.result)
  })

  it('fences destructive evidence and commits the exact audit, outbox, deletion, and receipt atomically', async () => {
    const db = await fixture()
    await seed(db)
    await seedOptionsValues(db)
    await db.execute(sql`CREATE TABLE test_backup (id TEXT PRIMARY KEY, retained INTEGER NOT NULL)`)
    await db.execute(sql`INSERT INTO test_backup VALUES ('backup-a', 1)`)
    await db.execute(sql`CREATE TABLE test_effects (kind TEXT PRIMARY KEY, event TEXT NOT NULL)`)
    const strategy = { kind: 'purge', backupId: 'backup-a' } as const
    const impact = await previewOptionsPageDeactivationD1(db, 'site', 1, context)
    let changeManifest: (manifest: FieldsBackupManifest) => FieldsBackupManifest = manifest => manifest
    let failOutbox = false
    const deps: D1OptionsPageDeactivationInput = {
      ...input('purge'),
      destructive: {
        async prepareBackup(prepare, required) {
          const manifest = changeManifest({ id: required.backupId, scopeHash: required.expectedScopeHash,
            corpusVersion: required.corpusVersion, corpusHash: required.corpusHash,
            itemCounts: required.counts, byteCount: 42, immutable: true })
          return { manifest, items: [prepare.prepare(sql`SELECT CASE WHEN EXISTS (SELECT 1 FROM test_backup
            WHERE id = ${required.backupId} AND retained = 1) THEN 1 ELSE json_extract('backup changed', '$') END`)] }
        },
        prepareAudit: (prepare, event) => [prepare.prepare(sql`INSERT INTO test_effects VALUES ('audit', ${JSON.stringify(event)})`)],
        prepareOutbox: (prepare, event) => [failOutbox ? prepare.prepare(sql`SELECT json_extract('outbox failed', '$')`)
          : prepare.prepare(sql`INSERT INTO test_effects VALUES ('outbox', ${JSON.stringify(event)})`)],
      },
    }
    const plan = () => prepareApplyOptionsPageDeactivationD1(db, 'site', impact.token, strategy, context, deps)
    await expect(prepareApplyOptionsPageDeactivationD1(db, 'site', impact.token, strategy, context, input('purge')))
      .rejects.toMatchObject({ code: 'backup-invalid' })
    const mismatches: Partial<FieldsBackupManifest>[] = [
      { id: 'different' }, { scopeHash: 'wrong' }, { corpusHash: 'wrong' }, { corpusVersion: 'wrong' }, { itemCounts: { values: 1 } },
    ]
    for (const fields of mismatches) {
      changeManifest = manifest => ({ ...manifest, ...fields })
      await expect(plan()).rejects.toMatchObject({ code: 'backup-invalid' })
    }
    changeManifest = manifest => manifest
    const guarded = await plan()
    await db.execute(sql`UPDATE field_value_nodes SET parent_node_id = 'site-value' WHERE node_id = 'other-value'`)
    await expect(db.batch(guarded.items)).rejects.toSatisfy(isD1BatchError)
    await expect(plan()).rejects.toMatchObject({ code: 'corpus-drift', detail: expect.stringContaining('external child') })
    await db.execute(sql`UPDATE field_value_nodes SET parent_node_id = NULL WHERE node_id = 'other-value'`)
    await db.execute(sql`UPDATE test_backup SET retained = 0`)
    await expect(db.batch(guarded.items)).rejects.toSatisfy(isD1BatchError)
    await db.execute(sql`UPDATE test_backup SET retained = 1`)
    failOutbox = true
    const failure = await plan()
    await expect(db.batch(failure.items)).rejects.toSatisfy(isD1BatchError)
    expect(await db.execute(sql`SELECT * FROM test_effects`)).toEqual([])
    expect(await db.execute(sql`SELECT node_id FROM field_value_nodes ORDER BY node_id`)).toHaveLength(2)
    expect(await db.execute(sql`SELECT operation_id FROM fields_operation_receipts WHERE operation_id = 'purge'`)).toEqual([])
    failOutbox = false
    const ready = await plan()
    await db.batch(ready.items)
    expect(await db.execute(sql`SELECT node_id FROM field_value_nodes ORDER BY node_id`)).toEqual([{ node_id: 'other-value' }])
    expect(await db.execute(sql`SELECT id FROM field_revisions ORDER BY id`)).toEqual([{ id: 'other-history' }])
    const events = await db.execute<{ kind: string; event: string }>(sql`SELECT * FROM test_effects ORDER BY kind`)
    expect(events.map(row => row.kind)).toEqual(['audit', 'outbox'])
    const affectedCounts = impact.affectedCounts
    const scopeHash = await fieldsRequestHash({ definitionKind: 'optionsPage', definitionKey: 'site', strategy,
      authorizationPolicyVersion: 'v1', corpusVersion: impact.valueCorpusVersion, corpusHash: impact.valueCorpusHash,
      previewToken: impact.token, affectedCounts })
    const expected = { operationId: 'purge', principalId: 'administrator', definitionKind: 'optionsPage', definitionKey: 'site', strategy,
      authorizationPolicyVersion: 'v1', corpusVersion: impact.valueCorpusVersion, corpusHash: impact.valueCorpusHash,
      previewToken: impact.token, affectedCounts, backup: { id: 'backup-a', scopeHash, immutable: true, byteCount: 42,
        corpusVersion: impact.valueCorpusVersion, corpusHash: impact.valueCorpusHash, itemCounts: affectedCounts } }
    expect(events.map(row => JSON.parse(row.event))).toEqual([expected, expected])
    const replay = await plan()
    await db.batch(replay.items)
    expect(replay.result).toEqual(ready.result)
    expect(await db.execute(sql`SELECT * FROM test_effects ORDER BY kind`)).toEqual(events)
  })

  it('restores a verified Options backup with the original revision and autosave metadata', async () => {
    const db = await fixture()
    await seed(db)
    const stamp = '2026-12-02T05:00:00.000Z'
    const group = {
      key: 'fields', title: 'Fields', active: true,
      location: [[{ parameter: 'entityType', operator: 'eq', value: 'options' }]],
      fields: [
        { key: 'title', name: 'title', label: 'Title', type: 'text', settings: {} },
        { key: 'profile', name: 'profile', label: 'Profile', type: 'group', settings: {
          fields: [{ key: 'label', name: 'label', label: 'Label', type: 'text', settings: {} }],
        } },
      ],
    }
    const groupHash = await fieldsRequestHash(group)
    await db.execute(sql`INSERT INTO field_definition_versions (group_key, revision, canonical_hash, definition, origin, created_at)
      VALUES ('fields', 1, ${groupHash}, ${JSON.stringify(group)}, 'db', ${stamp})`)
    await seedOptionsValues(db)
    await db.execute(sql`UPDATE field_value_nodes SET path = '/f:title' WHERE node_id = 'site-value'`)
    await db.execute(sql`INSERT INTO field_value_nodes (node_id, entity_type, entity_id, group_key, definition_revision,
      field_key, path, parent_node_id, node_kind, ordinal, value_text, created_at, updated_at) VALUES
      ('site-profile', 'options', 'site', 'fields', 1, 'profile', '/f:profile', NULL, 'group', 1, NULL, ${stamp}, ${stamp}),
      ('site-profile-label', 'options', 'site', 'fields', 1, 'label', '/f:profile/f:label', 'site-profile', 'leaf', 0, 'Nested', ${stamp}, ${stamp})`)
    await db.execute(sql`INSERT INTO field_revisions (id, entity_type, entity_id, parent_revision_id, parent_autosave_id,
      kind, retention_class, definition_versions, "values", created_at, created_by, source_version) VALUES
      ('site-auto', 'options', 'site', 'parent-1', 'previous-auto', 'autosave', 'short', '{"fields":1}',
      '{"fields":{"title":"Draft","profile":{"label":"Earlier"}}}', ${stamp}, 'editor', 'draft-v1')`)
    const data = JSON.stringify(await exportOptionsPageBackup(db, 'site', context))
    await db.execute(sql`CREATE TABLE restore_backup (id TEXT PRIMARY KEY, page TEXT NOT NULL, manifest TEXT NOT NULL, payload TEXT NOT NULL)`)
    await db.execute(sql`CREATE TABLE restore_effects (kind TEXT PRIMARY KEY, event TEXT NOT NULL)`)
    const impact = await previewOptionsPageDeactivationD1(db, 'site', 1, context)
    const strategy = { kind: 'purge', backupId: 'restore-a' } as const
    const manifest: FieldsBackupManifest = {
      id: strategy.backupId, scopeHash: await fieldsRequestHash({ definitionKind: 'optionsPage', definitionKey: 'site', strategy,
        authorizationPolicyVersion: 'v1', corpusVersion: impact.valueCorpusVersion, corpusHash: impact.valueCorpusHash,
        previewToken: impact.token, affectedCounts: impact.affectedCounts }),
      corpusVersion: impact.valueCorpusVersion, corpusHash: impact.valueCorpusHash, itemCounts: impact.affectedCounts,
      byteCount: new TextEncoder().encode(data).byteLength, immutable: true,
    }
    await db.execute(sql`INSERT INTO restore_backup VALUES (${manifest.id}, 'site', ${JSON.stringify(manifest)}, ${data})`)
    const purge = await prepareApplyOptionsPageDeactivationD1(db, 'site', impact.token, strategy, context, {
      ...input('purge-for-restore'),
      destructive: {
        prepareBackup: async prepare => ({ manifest, items: [prepare.prepare(sql`SELECT 1 FROM restore_backup WHERE id = ${manifest.id}`)] }),
        prepareAudit: prepare => [prepare.prepare(sql`SELECT 1`)],
        prepareOutbox: prepare => [prepare.prepare(sql`SELECT 1`)],
      },
    })
    await db.batch(purge.items)

    let failOutbox = false
    const deps: D1OptionsPageBackupRestoreInput = {
      ...input('restore-page'),
      async readBackup(reader, key, id) {
        const [row] = await reader.execute<{ manifest: string; payload: string }>(sql`SELECT manifest, payload FROM restore_backup WHERE id = ${id} AND page = ${key}`)
        if (!row) throw new Error('unavailable')
        return { manifest: JSON.parse(row.manifest), payload: JSON.parse(row.payload) } as FieldsBackupSnapshot
      },
      prepareAudit: (prepare, event) => [prepare.prepare(sql`INSERT INTO restore_effects VALUES ('audit', ${JSON.stringify(event)})`)],
      prepareOutbox: (prepare, event) => [failOutbox ? prepare.prepare(sql`SELECT json_extract('late failure', '$')`)
        : prepare.prepare(sql`INSERT INTO restore_effects VALUES ('outbox', ${JSON.stringify(event)})`)],
    }
    const preview = await previewOptionsPageBackupRestoreD1(db, 'site', manifest.id, context, deps)
    expect(preview).toMatchObject({ manifestId: manifest.id, restoredCounts: { optionsDefinitions: 1, values: 1, revisions: 2 } })
    await expect(previewOptionsPageBackupRestoreD1(db, 'other', manifest.id, context, deps)).rejects.toMatchObject({ code: 'backup-invalid' })
    const deniedLookup = vi.fn(deps.readBackup)
    await expect(previewOptionsPageBackupRestoreD1(db, 'site', manifest.id, { ...context,
      authorization: { ...context.authorization!, assert: () => { throw new Error('denied') } },
    }, { readBackup: deniedLookup })).rejects.toMatchObject({ code: 'access-denied' })
    expect(deniedLookup).not.toHaveBeenCalled()
    await expect(previewOptionsPageBackupRestoreD1(db, 'site', manifest.id, context,
      { ...deps, codePages: [defineOptionsPage(definition)] })).rejects.toMatchObject({ code: 'validation' })
    await expect(previewOptionsPageBackupRestoreD1(db, 'site', manifest.id, context,
      { ...deps, codePages: [defineOptionsPage({ ...definition, key: 'sibling' })] })).rejects.toMatchObject({ code: 'validation' })
    await expect(prepareRestoreOptionsPageBackupD1(db, 'site', manifest.id, 'a'.repeat(64), context, deps))
      .rejects.toMatchObject({ code: 'corpus-drift' })
    const plan = () => prepareRestoreOptionsPageBackupD1(db, 'site', manifest.id, preview.destinationCorpusHash, context, deps)
    const stale = await plan()
    await db.execute(sql`UPDATE restore_backup SET payload = ${`${data} `} WHERE id = ${manifest.id}`)
    await expect(db.batch(stale.items)).rejects.toSatisfy(isD1BatchError)
    await db.execute(sql`UPDATE restore_backup SET payload = ${data} WHERE id = ${manifest.id}`)
    failOutbox = true
    const rollback = await plan()
    await expect(db.batch(rollback.items)).rejects.toSatisfy(isD1BatchError)
    expect(await db.execute(sql`SELECT kind FROM restore_effects`)).toEqual([])
    expect(await resolveOptionsPages(db)).toMatchObject([{ version: 2, active: false }])

    failOutbox = false
    const restore = await plan()
    await db.batch(restore.items)
    expect(await resolveOptionsPages(db)).toMatchObject([{ version: 3, active: true }])
    expect(await exportOptionsPageBackup(db, 'site', context)).toEqual(JSON.parse(data))
    const replay = await plan()
    await db.batch(replay.items)
    expect(replay.result).toEqual(restore.result)
    expect(await db.execute(sql`SELECT kind FROM restore_effects ORDER BY kind`)).toEqual([{ kind: 'audit' }, { kind: 'outbox' }])
    await db.execute(sql`UPDATE authority SET active = 0`)
    await expect(db.batch(replay.items)).rejects.toSatisfy(isD1BatchError)
  })
})
