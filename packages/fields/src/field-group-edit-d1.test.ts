import { createD1Client, isD1BatchError, type D1Client } from '@openprim/db/sqlite/d1'
import { sql, type SQLWrapper } from 'drizzle-orm'
import { Miniflare } from 'miniflare'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyFieldGroupChange,
  createFieldGroup,
  exportFieldGroupBackup,
  exportFieldGroupBackupD1,
  fieldsBackupDestinationHash,
  prepareApplyFieldGroupChangeD1,
  prepareCreateFieldGroupD1,
  prepareRestoreFieldGroupBackupD1,
  previewFieldGroupBackupRestoreD1,
  previewFieldGroupChange,
  previewFieldGroupChangeD1,
  restoreFieldsBackup,
  type D1FieldGroupChangeDependencies,
  type D1FieldGroupBackupRestoreInput,
} from './definition-lifecycle.js'
import {
  defineFieldGroup,
  resolveFieldGroups,
  type FieldsBackupSnapshot,
  type FieldStorageValue,
  type FieldGroup,
  type FieldsContext,
} from './index.js'
import { fieldsRecursiveEavForwardMigrationSql } from './migrations/recursive-eav.js'
import { startPg } from './pg-harness.js'
import { fieldsRuntimeMigrationSql } from './revisions.js'
import { fieldsRequestHash } from './definition-lifecycle.js'
import { encodeFieldValueNodes } from './values.js'

const stamp = '2026-08-23T06:00:00.000Z'
const group: FieldGroup = {
  key: 'profile', title: 'Profile', active: true,
  location: [[{ parameter: 'entityType', operator: 'eq', value: 'content' }]],
  fields: [
    { key: 'title', name: 'title', label: 'Title', type: 'text', settings: {}, wrapper: { className: 'title-field' } },
    {
      key: 'items', name: 'items', label: 'Items', type: 'repeater',
      settings: { fields: [{ key: 'label', name: 'label', label: 'Label', type: 'text', settings: {} }] },
    },
  ],
}
const context: FieldsContext = {
  actor: { userId: 'admin', capabilities: ['fields.manage'] },
  authorization: {
    assert: () => undefined,
    assertDefinitionMigration: () => ({ policyVersion: 'definition-policy' }),
  },
}
const strategy = { kind: 'reject' } as const
const patch = { title: 'Revised profile' }
const deps: D1FieldGroupChangeDependencies = {
  async prepareAuthority(db, key) {
    expect(key).toBe(group.key)
    return [db.prepare(sql`SELECT CASE WHEN EXISTS (SELECT 1 FROM authority WHERE active = 1)
      THEN 1 ELSE json_extract('authority drift', '$') END`)]
  },
}
const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanup.splice(0).map(close => close())) })

async function d1Fixture() {
  const worker = new Miniflare({
    modules: true, d1Databases: ['DB'],
    script: 'export default { fetch() { return new Response(null); } }',
  })
  cleanup.push(() => worker.dispose())
  const db = createD1Client(await worker.getD1Database('DB'))
  const base = [
    `CREATE TABLE field_values (id TEXT PRIMARY KEY, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL,
      group_id TEXT NOT NULL, field_key TEXT NOT NULL, ordinal INTEGER NOT NULL, value_text TEXT, value_num REAL,
      value_bool INTEGER, value_date TEXT, ref_type TEXT, ref_id TEXT, ref_meta TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
    'CREATE TABLE field_groups (id TEXT PRIMARY KEY, key TEXT NOT NULL, definition TEXT, created_at TEXT, updated_at TEXT)',
    'CREATE TABLE authority (active INTEGER NOT NULL)',
    'INSERT INTO authority VALUES (1)',
  ]
  for (const statement of [...base, ...fieldsRecursiveEavForwardMigrationSql('d1'), ...fieldsRuntimeMigrationSql('d1')]) {
    await db.execute(sql.raw(statement))
  }
  const creation = await prepareCreateFieldGroupD1(db, group, context, {
    operationId: 'create-group',
    prepareAuthority: prepare => [prepare.prepare(sql`SELECT 1 FROM authority WHERE active = 1`)],
  })
  await db.batch(creation.items)
  await seedCorpus(db)
  return db
}

async function postgresFixture() {
  const pg = await startPg()
  cleanup.push(pg.stop)
  for (const statement of [...fieldsRecursiveEavForwardMigrationSql('postgres'), ...fieldsRuntimeMigrationSql('postgres')]) {
    await pg.db.execute(sql.raw(statement))
  }
  await pg.db.transaction(tx => createFieldGroup(tx, group, context, { operationId: 'create-group' }))
  await seedCorpus(pg.db)
  return pg.db
}

async function seedCorpus(db: { execute(query: ReturnType<typeof sql>): Promise<unknown> }) {
  const ids = new Map<string, string>()
  for (const row of encodeFieldValueNodes(group, { title: 'Stored title', items: [{ rowId: 'row-a', values: { label: 'Nested label' } }] }, {
    entityType: 'content', entityId: 'entry-a', definitionRevision: 1,
    nodeIdForPath(path) {
      let id = ids.get(path)
      if (!id) {
        id = crypto.randomUUID()
        ids.set(path, id)
      }
      return id
    },
  })) {
    await db.execute(sql`INSERT INTO field_value_nodes
      (node_id,entity_type,entity_id,group_key,definition_revision,field_key,path,parent_node_id,row_id,layout_key,node_kind,ordinal,
        is_null,value_text,value_number,value_boolean,value_date_time,value_ref,value_json,created_at,updated_at)
      VALUES (${row.nodeId},${row.entityType},${row.entityId},${row.groupKey},${row.definitionRevision},${row.fieldKey},${row.path},
        ${row.parentNodeId},${row.rowId},${row.layoutKey},${row.nodeKind},${row.ordinal},${row.isNull},${row.valueText},
        ${row.valueNumber},${row.valueBoolean},${row.valueDateTime},${row.valueRef},${row.valueJson},${stamp},${stamp})`)
  }
  await db.execute(sql`INSERT INTO field_revisions
    (id,entity_type,entity_id,parent_revision_id,kind,definition_versions,"values",block_document,created_at,created_by,source_version)
    VALUES (${crypto.randomUUID()}, 'content', 'entry-a', 'parent-a', 'revision', '{"profile":1}',
      '{"profile":{"title":"Previous title"}}', NULL, ${stamp}, 'admin', 'v1'),
      (${crypto.randomUUID()}, 'content', 'unrelated', 'parent-b', 'revision', '{"profile_old":1}',
      '{}', '[{"groupKey":"profile_old"}]', ${stamp}, 'admin', 'v1')`)
  await db.execute(sql`INSERT INTO field_block_documents
    (entity_type,entity_id,version,document,definition_versions,parent_revision_id,updated_by,updated_at)
    VALUES ('content', 'entry-a', 1, '{"children":[{"groupKey":"profile","values":{"title":"Nested title"}}]}', '{}', 'parent-a', 'admin', ${stamp})`)
  await db.execute(sql`INSERT INTO field_reusable_blocks (id,version,document,definition_versions,updated_by,updated_at)
    VALUES ('reusable-a', 1, '[]', '{"group:profile":1}', 'admin', ${stamp})`)
}

describe('native compatible field-group edit', () => {
  it('binds a complete field group backup to purge and restores native autosaves and historic pins', async () => {
    const db = await d1Fixture()
    await db.execute(sql`UPDATE field_value_nodes SET is_null=true,value_text=NULL WHERE path='/f:items/r:row-a/f:label'`)
    const document = '{"version":1,"roots":[]}'
    await db.execute(sql`UPDATE field_block_documents SET document=${document},definition_versions='{"group:profile":1}'`)
    await db.execute(sql`UPDATE field_reusable_blocks SET document=${document},deleted_at=${stamp}`)
    await db.execute(sql`INSERT INTO field_revisions (id,entity_type,entity_id,parent_revision_id,parent_autosave_id,kind,
      retention_class,definition_versions,"values",created_at,created_by,source_version)
      VALUES ('as-one','content','entry-a','parent-a','as-parent','autosave','recent','{"profile":1}',
        '{"profile":{"title":"Draft"}}',${stamp},'editor','draft-v1')`)
    await db.execute(sql`CREATE TABLE group_backups (id TEXT PRIMARY KEY, manifest TEXT NOT NULL, payload TEXT NOT NULL)`)
    await db.execute(sql`CREATE TABLE group_effects (kind TEXT PRIMARY KEY)`)
    const purge = { kind: 'purgeValues', backupId: 'backup-group-a' } as const
    const impact = await previewFieldGroupChangeD1(db, group.key, 1, { active: false }, purge, context)
    const payload = await exportFieldGroupBackupD1(db, group.key, context)
    expect(payload.revisions?.map(row => row.kind).sort()).toEqual(['autosave', 'revision'])
    const stored = JSON.stringify(payload)
    const manifest = { id: purge.backupId, corpusVersion: impact.valueCorpusVersion, corpusHash: impact.valueCorpusHash,
      itemCounts: impact.affectedCounts, byteCount: new TextEncoder().encode(stored).byteLength, immutable: true as const,
      scopeHash: await fieldsRequestHash({ definitionKind: 'group', definitionKey: group.key, strategy: purge,
        authorizationPolicyVersion: impact.authorizationPolicyVersion, corpusVersion: impact.valueCorpusVersion, corpusHash: impact.valueCorpusHash,
        previewToken: impact.token, affectedCounts: impact.affectedCounts }),
    }
    await db.execute(sql`INSERT INTO group_backups VALUES (${manifest.id},${JSON.stringify(manifest)},${stored})`)
    let refuseBackup = true
    const purgeDeps: D1FieldGroupChangeDependencies = { ...deps, purgeEffects: {
      async prepareBackup(prepare, check) {
        expect(check.payload).toEqual(payload)
        if (refuseBackup) return { manifest, items: [] }
        return { manifest, items: [prepare.prepare(sql`SELECT CASE WHEN EXISTS (SELECT 1 FROM group_backups
          WHERE id=${manifest.id} AND payload=${stored} AND manifest=${JSON.stringify(manifest)}) THEN 1 ELSE json_extract('backup changed','$') END`)] }
      },
      prepareAudit: prepare => [prepare.prepare(sql`INSERT INTO group_effects VALUES ('purge-audit')`)],
      prepareOutbox: prepare => [prepare.prepare(sql`INSERT INTO group_effects VALUES ('purge-outbox')`)],
    } }
    const reads = vi.fn()
    const measured = { prepare: db.prepare, execute<Row extends Record<string, unknown>>(query: SQLWrapper) {
      reads()
      return db.execute<Row>(query)
    } }
    const preparePurge = () => prepareApplyFieldGroupChangeD1(measured, impact.token, purge, 'purge-group', context, purgeDeps)
    await expect(preparePurge()).rejects.toMatchObject({ code: 'backup-invalid' })
    refuseBackup = false
    reads.mockClear()
    const pending = await preparePurge()
    expect(reads.mock.calls.length + pending.items.length + 5).toBeLessThanOrEqual(50)
    await expect(db.batch([...pending.items, db.prepare(sql`SELECT json_extract('late batch failure','$')`)])).rejects.toSatisfy(isD1BatchError)
    expect(await db.execute(sql`SELECT * FROM group_effects`)).toEqual([])
    await db.execute(sql`UPDATE field_revisions SET host_session_id='pending' WHERE id='as-one'`)
    await expect(db.batch(pending.items)).rejects.toSatisfy(isD1BatchError)
    await db.execute(sql`UPDATE field_revisions SET host_session_id=NULL WHERE id='as-one'`)
    await db.execute(sql`INSERT INTO field_block_documents (entity_type,entity_id,version,document,definition_versions,parent_revision_id,updated_by,updated_at)
      VALUES ('content','outside',1,'{"version":1,"roots":[{"reusableId":"reusable-a"}]}','{}','parent-b','admin',${stamp})`)
    await expect(db.batch(pending.items)).rejects.toSatisfy(isD1BatchError)
    await db.execute(sql`DELETE FROM field_block_documents WHERE entity_id='outside'`)
    await db.batch(pending.items)
    const replayPurge = await preparePurge()
    await db.batch(replayPurge.items)
    expect(replayPurge.result).toEqual(pending.result)
    expect(await db.execute(sql`SELECT * FROM field_value_nodes WHERE group_key='profile'`)).toEqual([])
    expect(await db.execute(sql`SELECT id FROM field_revisions WHERE entity_id='entry-a'`)).toEqual([])

    const restoreDeps: D1FieldGroupBackupRestoreInput = {
      ...deps, operationId: 'restore-group',
      async readBackup(reader, key, id) {
        expect(key).toBe(group.key)
        const [row] = await reader.execute<{ payload: string; manifest: string }>(sql`SELECT payload,manifest FROM group_backups WHERE id=${id}`)
        if (!row) throw new Error('unavailable')
        return { payload: JSON.parse(row.payload), manifest: JSON.parse(row.manifest) } as FieldsBackupSnapshot
      },
      prepareAudit: prepare => [prepare.prepare(sql`INSERT INTO group_effects VALUES ('restore-audit')`)],
      prepareOutbox: prepare => [prepare.prepare(sql`INSERT INTO group_effects VALUES ('restore-outbox')`)],
    }
    const restore = await previewFieldGroupBackupRestoreD1(db, group.key, purge.backupId, context, restoreDeps)
    const prepareRestore = () => prepareRestoreFieldGroupBackupD1(measured, group.key, purge.backupId,
      restore.destinationCorpusHash, context, restoreDeps)
    reads.mockClear()
    const recovered = await prepareRestore()
    expect(reads.mock.calls.length + recovered.items.length + 5).toBeLessThanOrEqual(50)
    await expect(db.batch([...recovered.items, db.prepare(sql`SELECT json_extract('late batch failure','$')`)])).rejects.toSatisfy(isD1BatchError)
    await db.execute(sql`UPDATE group_backups SET payload=${`${stored} `} WHERE id=${manifest.id}`)
    await expect(db.batch(recovered.items)).rejects.toSatisfy(isD1BatchError)
    await db.execute(sql`UPDATE group_backups SET payload=${stored} WHERE id=${manifest.id}`)
    await db.batch(recovered.items)
    const replayRestore = await prepareRestore()
    await db.batch(replayRestore.items)
    expect(replayRestore.result).toEqual(recovered.result)
    expect(await db.execute(sql`SELECT current_revision,active FROM field_group_definitions WHERE key='profile'`))
      .toEqual([{ current_revision: 3, active: 1 }])
    expect(await db.execute(sql`SELECT DISTINCT definition_revision FROM field_value_nodes WHERE group_key='profile'`))
      .toEqual([{ definition_revision: 1 }])
    expect(await db.execute(sql`SELECT is_null,value_text FROM field_value_nodes WHERE path='/f:items/r:row-a/f:label'`))
      .toEqual([{ is_null: 1, value_text: null }])
    expect(await db.execute(sql`SELECT parent_autosave_id,retention_class,created_by FROM field_revisions WHERE id='as-one'`))
      .toEqual([{ parent_autosave_id: 'as-parent', retention_class: 'recent', created_by: 'editor' }])
    expect(await db.execute(sql`SELECT deleted_at FROM field_reusable_blocks WHERE id='reusable-a'`)).toEqual([{ deleted_at: stamp }])
    expect(await db.execute(sql`SELECT kind FROM group_effects ORDER BY kind`)).toHaveLength(4)
  })

  it('restores complete group backups through the existing PostgreSQL callback', async () => {
    const db = await postgresFixture()
    await db.execute(sql`UPDATE field_value_nodes SET is_null=true,value_text=NULL WHERE path='/f:items/r:row-a/f:label'`)
    const document = '{"version":1,"roots":[]}'
    await db.execute(sql`UPDATE field_block_documents SET document=${document},definition_versions='{"group:profile":1}'`)
    await db.execute(sql`UPDATE field_reusable_blocks SET document=${document},deleted_at=${stamp}`)
    const autosave = crypto.randomUUID()
    await db.execute(sql`INSERT INTO field_revisions (id,entity_type,entity_id,parent_revision_id,parent_autosave_id,kind,
      retention_class,definition_versions,"values",created_at,created_by,source_version)
      VALUES (${autosave},'content','entry-a','parent-a','as-parent','autosave','recent','{"profile":1}',
        '{"profile":{"title":"Draft"}}',${stamp},'editor','draft-v1')`)
    const purge = { kind: 'purgeValues', backupId: 'backup-group-pg' } as const
    const impact = await previewFieldGroupChange(db, group.key, 1, { active: false }, purge, context)
    const payload = await exportFieldGroupBackup(db, group.key, context)
    const manifest = { id: purge.backupId, corpusVersion: impact.valueCorpusVersion, corpusHash: impact.valueCorpusHash,
      itemCounts: impact.affectedCounts, byteCount: new TextEncoder().encode(JSON.stringify(payload)).byteLength, immutable: true as const,
      scopeHash: await fieldsRequestHash({ definitionKind: 'group', definitionKey: group.key, strategy: purge,
        authorizationPolicyVersion: impact.authorizationPolicyVersion, corpusVersion: impact.valueCorpusVersion, corpusHash: impact.valueCorpusHash,
        previewToken: impact.token, affectedCounts: impact.affectedCounts }),
    }
    const backups = { verify: async () => manifest, read: async () => ({ manifest, payload: payload as unknown as FieldStorageValue }) }
    const effects = { audit: { record: async () => undefined }, outbox: { enqueue: async () => undefined } }
    await db.transaction(tx => applyFieldGroupChange(tx, impact.token, purge, 'pg-purge', context, { backups, effects }))
    const destination = await fieldsBackupDestinationHash(db, payload)
    await db.transaction(tx => restoreFieldsBackup(tx, manifest, destination, 'pg-restore', context, effects, backups))
    await db.transaction(async tx => {
      expect(await tx.execute(sql`SELECT DISTINCT definition_revision FROM field_value_nodes WHERE group_key='profile'`)).toEqual([{ definition_revision: 1 }])
      expect(await tx.execute(sql`SELECT is_null,value_text FROM field_value_nodes WHERE path='/f:items/r:row-a/f:label'`))
        .toEqual([{ is_null: true, value_text: null }])
      expect(await tx.execute(sql`SELECT parent_autosave_id,retention_class FROM field_revisions WHERE id=${autosave}`))
        .toEqual([{ parent_autosave_id: 'as-parent', retention_class: 'recent' }])
    })
  })
  it('matches callback behavior and preserves existing node, history, and document rows', async () => {
    const db = await d1Fixture()
    const pg = await postgresFixture()
    const readCorpus = () => Promise.all([
      db.execute(sql`SELECT * FROM field_value_nodes`),
      db.execute(sql`SELECT * FROM field_revisions WHERE entity_id = 'entry-a'`),
      db.execute(sql`SELECT * FROM field_block_documents`),
      db.execute(sql`SELECT * FROM field_reusable_blocks`),
    ])
    const before = await readCorpus()
    const preview = await previewFieldGroupChangeD1(db, group.key, 1, patch, strategy, context)
    const callback = await previewFieldGroupChange(pg, group.key, 1, patch, strategy, context)
    expect(preview.affectedCounts).toEqual({ nodes: 4, entities: 1, revisions: 1, documents: 2 })
    expect(preview.affectedCounts).toEqual(callback.affectedCounts)
    expect(preview.incompatibilities).toEqual([])
    const malformed = { title: 1 as never }
    await expect(previewFieldGroupChangeD1(db, group.key, 1, malformed, strategy, context))
      .rejects.toMatchObject({ code: 'validation', field: 'definition.title' })
    await expect(previewFieldGroupChange(pg, group.key, 1, malformed, strategy, context))
      .rejects.toMatchObject({ code: 'validation', field: 'definition.title' })
    const prepared = await prepareApplyFieldGroupChangeD1(db, preview.token, strategy, 'group:edit', context, deps)
    expect((await resolveFieldGroups(db))[0]).toMatchObject({ title: group.title, version: 1 })
    await db.execute(sql`UPDATE field_revisions SET block_document = '[{"groupKey":"another_group"}]' WHERE entity_id = 'unrelated'`)
    await db.batch(prepared.items)
    expect(await readCorpus()).toEqual(before)
    const result = await pg.transaction(tx => applyFieldGroupChange(tx, callback.token, strategy, 'group:edit', context))
    expect(prepared.result).toEqual(result)
    expect(prepared.result).toMatchObject({ title: patch.title, version: 2, revision: 2 })
  })

  it('retains incompatible stored values and historical pins through removal and deactivation', async () => {
    const db = await d1Fixture()
    const pg = await postgresFixture()
    const evidence = () => Promise.all([
      db.execute(sql`SELECT * FROM field_value_nodes ORDER BY node_id`),
      db.execute(sql`SELECT * FROM field_revisions ORDER BY id`),
      db.execute(sql`SELECT * FROM field_block_documents ORDER BY entity_id`),
      db.execute(sql`SELECT * FROM field_reusable_blocks ORDER BY id`),
    ])
    const original = await evidence()
    const retain = { kind: 'retainValues' } as const
    const remove = { fields: [] }
    const preview = await previewFieldGroupChangeD1(db, group.key, 1, remove, retain, context)
    expect(preview.incompatibilities).toEqual(expect.arrayContaining([expect.stringMatching(/^removed:/)]))
    const plan = await prepareApplyFieldGroupChangeD1(db, preview.token, retain, 'group:retain', context, deps)
    await db.batch(plan.items)
    const pgPreview = await previewFieldGroupChange(pg, group.key, 1, remove, retain, context)
    const pgResult = await pg.transaction(tx => applyFieldGroupChange(tx, pgPreview.token, retain, 'group:retain', context))
    expect(plan.result).toEqual(pgResult)
    expect(plan.result).toMatchObject({ active: true, fields: [], version: 2, revision: 2 })

    const deactivate = { kind: 'deactivate' } as const
    const inactive = await previewFieldGroupChangeD1(db, group.key, 2, { active: true }, deactivate, context)
    expect(inactive.incompatibilities).toEqual(['deactivate-with-data'])
    const change = await prepareApplyFieldGroupChangeD1(db, inactive.token, deactivate, 'group:deactivate', context, deps)
    await db.batch(change.items)
    const replay = await prepareApplyFieldGroupChangeD1(db, inactive.token, deactivate, 'group:deactivate', context, deps)
    await db.batch(replay.items)
    expect(replay.result).toEqual(change.result)
    expect(change.result).toMatchObject({ active: false, version: 3, revision: 3 })
    expect(await db.execute(sql`SELECT revision FROM field_definition_versions WHERE group_key = ${group.key} ORDER BY revision`))
      .toEqual([{ revision: 1 }, { revision: 2 }, { revision: 3 }])
    expect(await evidence()).toEqual(original)
  })

  it('maps recursive values and current documents while retaining row identities and history', async () => {
    const db = await d1Fixture()
    const pg = await postgresFixture()
    const migrated: FieldGroup['fields'] = [
      { key: 'headline', name: 'headline', label: 'Headline', type: 'text', settings: {} },
      { key: 'items', name: 'items', label: 'Items', type: 'repeater', settings: { fields: [
        { key: 'description', name: 'description', label: 'Description', type: 'text', settings: {} },
      ] } },
    ]
    const move = { kind: 'migrateValues', mappings: [
      { from: ['title'], to: ['headline'] },
      { from: ['items'], to: ['items'] },
      { from: ['items', 'label'], to: ['items', 'description'] },
    ] } as const
    const duplicate = { ...move, mappings: [move.mappings[0], move.mappings[1], { from: ['items', 'label'], to: ['headline'] }] } as const
    await expect(previewFieldGroupChangeD1(db, group.key, 1, { fields: migrated }, duplicate, context))
      .rejects.toMatchObject({ code: 'validation' })
    const mismatch: FieldGroup['fields'] = [{ key: 'headline', name: 'headline', label: 'Headline', type: 'number', settings: {} }, migrated[1]!]
    await expect(previewFieldGroupChangeD1(db, group.key, 1, { fields: mismatch }, move, context))
      .rejects.toMatchObject({ code: 'validation' })
    const before = await db.execute(sql`SELECT * FROM field_revisions ORDER BY id`)
    const row = await db.execute(sql`SELECT node_id AS id FROM field_value_nodes WHERE row_id = 'row-a'`)
    const impact = await previewFieldGroupChangeD1(db, group.key, 1, { fields: migrated }, move, context)
    const prepare = (id: string) => prepareApplyFieldGroupChangeD1(db, impact.token, move, id, context, deps)
    const prepared = await prepare('map-native')
    await expect(db.batch([...prepared.items, db.prepare(sql`SELECT json_extract('late batch failure', '$')`)]))
      .rejects.toSatisfy(isD1BatchError)
    expect(await db.execute(sql`SELECT node_id AS id FROM field_value_nodes WHERE row_id = 'row-a'`)).toEqual(row)

    await db.execute(sql`UPDATE field_value_nodes SET host_session_id = 'pending' WHERE row_id = 'row-a'`)
    await expect(db.batch(prepared.items)).rejects.toSatisfy(isD1BatchError)
    await expect(prepare('map-native')).rejects.toMatchObject({ code: 'corpus-drift' })
    await db.execute(sql`UPDATE field_value_nodes SET host_session_id = NULL WHERE row_id = 'row-a'`)
    await db.execute(sql`INSERT INTO fields_import_staging (host_session_id, section, ordinal, canonical_hash, payload, created_at)
      VALUES ('transfer', 'definitions', 0, 'hash', '{"after":{"definition":{"key":"profile"}}}', ${stamp})`)
    await expect(db.batch(prepared.items)).rejects.toSatisfy(isD1BatchError)
    await db.execute(sql`DELETE FROM fields_import_staging WHERE host_session_id = 'transfer'`)
    await db.execute(sql`INSERT INTO field_value_nodes (node_id, entity_type, entity_id, group_key, definition_revision,
      field_key, path, parent_node_id, node_kind, ordinal, value_text, created_at, updated_at)
      SELECT 'foreign-node', 'content', 'outside', 'other', 1, 'field', '/f:field', node_id, 'leaf', 0, 'Outside', ${stamp}, ${stamp}
      FROM field_value_nodes WHERE row_id = 'row-a'`)
    await expect(db.batch(prepared.items)).rejects.toSatisfy(isD1BatchError)
    await expect(prepare('map-native')).rejects.toMatchObject({ code: 'corpus-drift' })
    await db.execute(sql`DELETE FROM field_value_nodes WHERE node_id = 'foreign-node'`)

    await db.batch(prepared.items)
    const callback = await previewFieldGroupChange(pg, group.key, 1, { fields: migrated }, move, context)
    const pgResult = await pg.transaction(tx => applyFieldGroupChange(tx, callback.token, move, 'map-native', context))
    expect(prepared.result).toEqual(pgResult)
    const corpus = sql`SELECT path, definition_revision AS revision, value_text AS value FROM field_value_nodes ORDER BY path`
    const rows = await db.execute(corpus)
    expect(rows).toEqual(await pg.transaction(tx => tx.execute(corpus)))
    expect(rows).toContainEqual({ path: '/f:items/r:row-a/f:description', revision: 2, value: 'Nested label' })
    expect(rows).toContainEqual({ path: '/f:headline', revision: 2, value: 'Stored title' })
    expect(await db.execute(sql`SELECT node_id AS id FROM field_value_nodes WHERE row_id = 'row-a'`)).toEqual(row)
    expect(await db.execute(sql`SELECT * FROM field_revisions ORDER BY id`)).toEqual(before)
    const documents = await db.execute<{ document: string }>(sql`SELECT document FROM field_block_documents`)
    expect(JSON.parse(documents[0]!.document)).toEqual({ children: [{ groupKey: 'profile', definitionRevision: 2, values: { headline: 'Nested title' } }] })
    expect(await db.execute(sql`SELECT definition_versions AS pin FROM field_reusable_blocks`)).toEqual([{ pin: '{"group:profile":2}' }])
    const replay = await prepare('map-native')
    await db.batch(replay.items)
    expect(replay.result).toEqual(prepared.result)
  })

  it('requires explicit drop authority and includes audit and outbox in the same D1 batch', async () => {
    const db = await d1Fixture()
    const drop = { kind: 'migrateValues', mappings: [{ from: ['title'], to: null }] } as const
    const next = { fields: group.fields.slice(1) }
    const denied = { ...context, authorization: { ...context.authorization!,
      assert: (actor: unknown, action: string) => { if (action === 'delete') throw new Error('unavailable') },
    } }
    await expect(previewFieldGroupChangeD1(db, group.key, 1, next, drop, denied)).rejects.toMatchObject({ code: 'access-denied' })
    const impact = await previewFieldGroupChangeD1(db, group.key, 1, next, drop, context)
    await expect(prepareApplyFieldGroupChangeD1(db, impact.token, drop, 'audited-drop', context, deps))
      .rejects.toMatchObject({ code: 'capability-unavailable' })
    await db.execute(sql`CREATE TABLE migration_effects (kind TEXT PRIMARY KEY, event TEXT NOT NULL)`)
    let failOutbox = true
    const effects: D1FieldGroupChangeDependencies = { ...deps, migrationEffects: {
      prepareAudit: (prepare, event) => [prepare.prepare(sql`INSERT INTO migration_effects VALUES ('audit', ${JSON.stringify(event)})`)],
      prepareOutbox: (prepare, event) => [failOutbox ? prepare.prepare(sql`SELECT json_extract('late failure', '$')`)
        : prepare.prepare(sql`INSERT INTO migration_effects VALUES ('outbox', ${JSON.stringify(event)})`)],
    } }
    const prepare = () => prepareApplyFieldGroupChangeD1(db, impact.token, drop, 'audited-drop', context, effects)
    const failed = await prepare()
    await expect(db.batch(failed.items)).rejects.toSatisfy(isD1BatchError)
    expect(await db.execute(sql`SELECT kind FROM migration_effects`)).toEqual([])
    expect(await db.execute(sql`SELECT field_key FROM field_value_nodes WHERE field_key = 'title'`)).toHaveLength(1)
    failOutbox = false
    const committed = await prepare()
    await db.batch(committed.items)
    const replay = await prepare()
    await db.batch(replay.items)
    expect(replay.result).toEqual(committed.result)
    expect(await db.execute(sql`SELECT field_key FROM field_value_nodes WHERE field_key = 'title'`)).toEqual([])
    const recorded = await db.execute<{ kind: string; event: string }>(sql`SELECT kind, event FROM migration_effects ORDER BY kind`)
    expect(recorded.map(row => row.kind)).toEqual(['audit', 'outbox'])
    for (const { event } of recorded) expect(JSON.parse(event)).toMatchObject({
      kind: 'fieldGroupValuesDropped', groupKey: group.key, droppedPaths: [['title']], valueCorpusHash: impact.valueCorpusHash,
    })
  })

  it('guards membership changes, value drift, and current immutable revision evidence', async () => {
    const db = await d1Fixture()
    const preview = await previewFieldGroupChangeD1(db, group.key, 1, patch, strategy, context)
    await db.execute(sql`UPDATE field_value_nodes SET value_text = 'New value' WHERE group_key = ${group.key} AND field_key = 'title'`)
    await expect(prepareApplyFieldGroupChangeD1(db, preview.token, strategy, 'stale-preview', context, deps))
      .rejects.toMatchObject({ code: 'corpus-drift' })
    const current = await previewFieldGroupChangeD1(db, group.key, 1, patch, strategy, context)
    const prepared = await prepareApplyFieldGroupChangeD1(db, current.token, strategy, 'stale-batch', context, deps)
    await db.execute(sql`UPDATE field_revisions SET block_document = '[{"groupKey":"profile"}]' WHERE entity_id = 'unrelated'`)
    await expect(db.batch(prepared.items)).rejects.toSatisfy(isD1BatchError)

    const former = await previewFieldGroupChangeD1(db, group.key, 1, patch, strategy, context)
    const another = await prepareApplyFieldGroupChangeD1(db, former.token, strategy, 'stale-immutable', context, deps)
    await db.execute(sql`DELETE FROM field_definition_versions WHERE group_key = ${group.key} AND revision = 1`)
    await expect(db.batch(another.items)).rejects.toSatisfy(isD1BatchError)
    expect((await resolveFieldGroups(db))[0]).toMatchObject({ title: group.title, version: 1 })
  })

  it('checks authority before evidence and rejects ownership and incompatible changes', async () => {
    const db = await d1Fixture()
    const reserved = { ...deps, codeGroups: [defineFieldGroup(group)] }
    const observe = vi.fn()
    const observed: Pick<D1Client, 'execute' | 'prepare'> = {
      execute<Row extends Record<string, unknown>>(statement: SQLWrapper) {
        observe(statement)
        return db.execute<Row>(statement)
      },
      prepare: db.prepare,
    }
    await expect(previewFieldGroupChangeD1(observed, group.key, 1, patch, strategy, context, reserved))
      .rejects.toMatchObject({ code: 'validation', detail: expect.stringContaining('code-owned') })
    expect(observe).not.toHaveBeenCalled()
    const preview = await previewFieldGroupChangeD1(db, group.key, 1, patch, strategy, context)
    await expect(prepareApplyFieldGroupChangeD1(observed, preview.token, strategy, 'denied', context, {
      ...deps, prepareAuthority: () => [],
    })).rejects.toMatchObject({ code: 'capability-unavailable' })
    expect(observe).not.toHaveBeenCalled()
    await expect(prepareApplyFieldGroupChangeD1(observed, preview.token, strategy, 'code-key', context, reserved))
      .rejects.toMatchObject({ code: 'validation', detail: expect.stringContaining('code-owned') })
    expect(observe).not.toHaveBeenCalled()

    const incompatible = await previewFieldGroupChangeD1(db, group.key, 1, { fields: [] }, strategy, context)
    expect(incompatible.incompatibilities).toContain('removed:["title"]')
    await expect(prepareApplyFieldGroupChangeD1(db, incompatible.token, strategy, 'incompatible', context, deps))
      .rejects.toMatchObject({ code: 'validation', detail: expect.stringContaining('incompatible') })
  })

  it('rolls back late batch failure and fences exact replay, racing claims, and revocation', async () => {
    const db = await d1Fixture()
    const preview = await previewFieldGroupChangeD1(db, group.key, 1, patch, strategy, context)
    const plan = () => prepareApplyFieldGroupChangeD1(db, preview.token, strategy, 'same-edit', context, deps)
    const first = await plan()
    const raced = await plan()
    await expect(db.batch([...first.items, db.prepare(sql`SELECT json_extract('late batch failure', '$')`)]))
      .rejects.toSatisfy(isD1BatchError)
    expect(await db.execute(sql`SELECT operation_id FROM fields_operation_receipts WHERE operation_id = 'same-edit'`)).toEqual([])
    expect(await db.execute(sql`SELECT revision FROM field_definition_versions ORDER BY revision`)).toEqual([{ revision: 1 }])
    await db.batch(first.items)
    await expect(db.batch(raced.items)).rejects.toSatisfy(isD1BatchError)
    const replay = await plan()
    expect(replay.result).toEqual(first.result)
    await db.batch(replay.items)
    await db.execute(sql`UPDATE fields_operation_receipts SET result = result || ' ' WHERE operation_id = 'same-edit'`)
    await expect(db.batch(replay.items)).rejects.toSatisfy(isD1BatchError)
    const currentReplay = await plan()
    await db.execute(sql`UPDATE authority SET active = 0`)
    await expect(db.batch(currentReplay.items)).rejects.toSatisfy(isD1BatchError)
    expect(await db.execute(sql`SELECT revision FROM field_definition_versions ORDER BY revision`))
      .toEqual([{ revision: 1 }, { revision: 2 }])
  })

  it('guards exact large JSON documents and splits accumulated evidence across D1 bindings', async () => {
    const db = await d1Fixture()
    const escaped = JSON.stringify([{ groupKey: 'profile', body: 'a"'.repeat(250_000) }])
    await db.execute(sql`UPDATE field_block_documents SET document = ${escaped} WHERE entity_id = 'entry-a'`)
    const wide = JSON.stringify([{ groupKey: 'profile', body: 'b'.repeat(510_000) }])
    for (const id of ['wide-one', 'wide-two']) {
      await db.execute(sql`INSERT INTO field_reusable_blocks (id,version,document,definition_versions,updated_by,updated_at)
        VALUES (${id}, 1, ${wide}, '{}', 'admin', ${stamp})`)
    }
    const preview = await previewFieldGroupChangeD1(db, group.key, 1, patch, strategy, context)
    expect(preview.affectedCounts.documents).toBe(4)
    const prepare = () => prepareApplyFieldGroupChangeD1(db, preview.token, strategy, 'wide-edit', context, deps)
    const stale = await prepare()
    await db.execute(sql`UPDATE field_reusable_blocks SET document = document || ' ' WHERE id = 'wide-two'`)
    await expect(db.batch(stale.items)).rejects.toSatisfy(isD1BatchError)
    await db.execute(sql`UPDATE field_reusable_blocks SET document = ${wide} WHERE id = 'wide-two'`)
    const current = await prepare()
    await db.batch(current.items)
    expect(current.result).toMatchObject({ title: patch.title, revision: 2 })
  })
})
