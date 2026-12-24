import { afterEach, describe, expect, it } from 'vitest'
import { Miniflare } from 'miniflare'
import { sql } from 'drizzle-orm'
import { createD1Client, isD1BatchError } from '@openprim/db/sqlite/d1'
import { makePgHarness } from './pg-harness.js'
import { canonicalFieldGroupHash, type FieldGroup } from './schema.js'
import { fieldsRecursiveEavForwardMigrationSql } from './migrations/recursive-eav.js'
import { fieldsRequestHash, FieldsLifecycleError } from './definition-lifecycle.js'
import {
  captureFieldsRevision,
  diffFieldsRevisions,
  fieldsRuntimeMigrationSql,
  isFieldsLifecycleError,
  prepareCaptureFieldsRevisionD1,
  prepareRestoreFieldsRevisionD1,
  getFieldsRevision,
  listFieldsRevisions,
  restoreFieldsRevision,
} from './revisions.js'
import type { FieldsChange } from './record-change.js'
import { getValues } from './record-values.js'
import type { FieldsSchema } from './schema.js'
import type { FieldsAuthorization, FieldsContext } from './types.js'
import type { Actor } from '@openprim/util/actor'

const group: FieldGroup = Object.freeze({
  key: 'profile',
  title: 'Profile',
  active: true,
  location: Object.freeze([]),
  fields: Object.freeze([
    Object.freeze({ key: 'title', name: 'title', label: 'Title', type: 'text', settings: Object.freeze({}) }),
    Object.freeze({ key: 'secret', name: 'secret', label: 'Secret', type: 'password', settings: Object.freeze({ hasherKey: 'test' }) }),
  ]),
})
const actor: Actor = Object.freeze({ userId: 'editor-1', capabilities: ['fields.read', 'fields.write'] })
const authorization: FieldsAuthorization = Object.freeze({
  assert: () => undefined,
  assertDefinitionMigration: () => ({ policyVersion: 'policy-1' }),
})
const context: FieldsContext = Object.freeze({ actor, authorization })
const options = { authorization }
const ref = Object.freeze({ entityType: 'content', entityId: 'entry-1' })
const entry = { type: 'content', id: 'entry-1' }

let teardown: (() => Promise<void>) | undefined
afterEach(async () => { await teardown?.(); teardown = undefined })

async function fixture() {
  const harness = await makePgHarness()
  teardown = harness.teardown
  for (const statement of fieldsRecursiveEavForwardMigrationSql('postgres')) await harness.db.execute(sql.raw(statement))
  for (const statement of fieldsRuntimeMigrationSql('postgres')) await harness.db.execute(sql.raw(statement))
  const hash = await canonicalFieldGroupHash(group)
  await harness.db.execute(sql`
    INSERT INTO field_definition_versions (group_key, revision, canonical_hash, definition, origin, created_at)
    VALUES (${group.key}, 1, ${hash}, ${JSON.stringify(group)}, 'db', ${new Date('2026-08-22T00:00:00.000Z').toISOString()})
  `)
  await writeCurrent(harness.db, 'A', true)
  return harness
}

async function writeCurrent(db: Awaited<ReturnType<typeof makePgHarness>>['db'], title: string, configured: boolean) {
  await db.execute(sql`DELETE FROM field_value_nodes WHERE entity_type = ${ref.entityType} AND entity_id = ${ref.entityId}`)
  await db.execute(sql`
    INSERT INTO field_value_nodes
      (node_id,entity_type,entity_id,group_key,definition_revision,field_key,path,parent_node_id,row_id,layout_key,node_kind,ordinal,is_null,value_text,value_number,value_boolean,value_date_time,value_ref,value_json,created_at,updated_at)
    VALUES
      (${crypto.randomUUID()},${ref.entityType},${ref.entityId},'profile',1,'title','/f:title',NULL,NULL,NULL,'leaf',0,false,${title},NULL,NULL,NULL,NULL,NULL,NOW(),NOW()),
      (${crypto.randomUUID()},${ref.entityType},${ref.entityId},'profile',1,'secret','/f:secret',NULL,NULL,NULL,'leaf',1,false,NULL,NULL,NULL,NULL,NULL,${JSON.stringify({ configured })},NOW(),NOW())
  `)
}

async function currentVersion(title: string, configured: boolean): Promise<string> {
  return fieldsRequestHash({
    definitionVersions: { profile: 1 },
    values: { profile: { secret: { configured }, title } },
    blockDocument: null,
  })
}

async function d1RevisionFixture(nodeCount: number, valueBytes = 0) {
  const miniflare = new Miniflare({
    modules: true,
    script: `export default { fetch(){ return new Response('ok') } }`,
    d1Databases: { DB: '00000000-0000-4000-8000-000000000051' },
  })
  teardown = () => miniflare.dispose()
  const binding = await miniflare.getD1Database('DB')
  await binding.exec(`
    CREATE TABLE field_values (id TEXT PRIMARY KEY,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,group_id TEXT NOT NULL,field_key TEXT NOT NULL,ordinal INTEGER NOT NULL,value_text TEXT,value_num REAL,value_bool INTEGER,value_date TEXT,ref_type TEXT,ref_id TEXT,ref_meta TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
    CREATE TABLE field_groups (id TEXT PRIMARY KEY,key TEXT NOT NULL,definition TEXT,created_at TEXT,updated_at TEXT);
  `)
  for (const statement of fieldsRecursiveEavForwardMigrationSql('d1')) await binding.prepare(statement).run()
  for (const statement of fieldsRuntimeMigrationSql('d1')) await binding.prepare(statement).run()

  const fields = Array.from({ length: nodeCount }, (_, index) => Object.freeze({
    key: `field${index}`,
    name: `field${index}`,
    label: `Field ${index}`,
    type: 'text' as const,
    settings: Object.freeze({}),
  }))
  const definition: FieldGroup = Object.freeze({ key: 'large', title: 'Large', active: true, location: Object.freeze([]), fields: Object.freeze(fields) })
  const hash = await canonicalFieldGroupHash(definition)
  const now = '2026-08-23T00:00:00.000Z'
  await binding.prepare('INSERT INTO field_definition_versions (group_key,revision,canonical_hash,definition,origin,created_at) VALUES (?,?,?,?,?,?)')
    .bind(definition.key, 1, hash, JSON.stringify(definition), 'db', now).run()
  const values: Record<string, string> = {}
  const inserts: ReturnType<typeof binding.prepare>[] = []
  for (let index = 0; index < nodeCount; index++) {
    const key = `field${index}`
    values[key] = valueBytes > 0 ? 'x'.repeat(valueBytes) : `value-${index}`
    inserts.push(binding.prepare(`INSERT INTO field_value_nodes
      (node_id,entity_type,entity_id,group_key,definition_revision,field_key,path,parent_node_id,row_id,layout_key,node_kind,ordinal,is_null,value_text,value_number,value_boolean,value_date_time,value_ref,value_json,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(`node-${index}`, ref.entityType, ref.entityId, definition.key, 1, key, `/f:${key}`, null, null, null, 'leaf', index, 0, values[key], null, null, null, null, null, now, now))
  }
  // Seed the same real D1 rows with bounded batches instead of one RPC per node.
  for (let offset = 0; offset < inserts.length; offset += 50) {
    await binding.batch(inserts.slice(offset, offset + 50))
  }
  const client = createD1Client<FieldsSchema>(binding as never)
  const expectedVersion = await fieldsRequestHash({ definitionVersions: { large: 1 }, values: { large: values }, blockDocument: null })
  return { binding, client, expectedVersion }
}

describe('fields revisions', () => {
  it('captures immutable snapshots, redacts password material, and replays the same operation exactly', async () => {
    const { db } = await fixture()
    const expectedVersion = await currentVersion('A', true)
    const command = { ref: entry, expectedVersion, operationId: 'revision:1', parentRevisionId: 'content-revision-1' }
    const seen: string[] = []
    const heard = { ...options, onChange: ({ action, type, id, userId }: FieldsChange) => { seen.push(`${action} ${type} ${id} ${userId}`); return [] } }
    const first = await captureFieldsRevision(db, actor, command, heard)
    await writeCurrent(db, 'Changed since', true)
    const replay = await db.transaction((tx) => captureFieldsRevision(tx, actor, command, heard))

    expect(seen).toEqual(['revision.saved content entry-1 editor-1'])
    expect(replay.id).toBe(first.id)
    expect(first.values).toEqual({ profile: { secret: { configured: true }, title: 'A' } })
    expect(JSON.stringify(first)).not.toContain('password')
    expect(await getFieldsRevision(db, actor, { ref: entry, revisionId: first.id }, options)).toEqual(first)
  })

  it('saves a version together with your own queries, or neither', async () => {
    const { db } = await fixture()
    const command = { ref: entry, expectedVersion: await currentVersion('A', true), operationId: 'revision:together', parentRevisionId: 'content-revision-1' }
    await expect(captureFieldsRevision(db, actor, command, { ...options, onChange: () => [sql`INSERT INTO no_such_table VALUES (1)`] })).rejects.toThrow()
    await expect(captureFieldsRevision(db, actor, { ...command, expectedVersion: 'older' }, options)).rejects.toMatchObject({ code: 'stale-version' })
    expect((await listFieldsRevisions(db, actor, { ref: entry, limit: 10 }, options)).items).toEqual([])
  })

  it('restores values under a new immutable revision without restoring password credentials and paginates stably', async () => {
    const { db } = await fixture()
    const source = await captureFieldsRevision(db, actor, {
      ref: entry, expectedVersion: await currentVersion('A', true), operationId: 'revision:source', parentRevisionId: 'content-revision-1',
    }, options)

    await writeCurrent(db, 'B', false)
    const block = { version: 1, roots: [] }
    await db.execute(sql`INSERT INTO field_block_documents
      (entity_type, entity_id, document, definition_versions, parent_revision_id, updated_by)
      VALUES (${ref.entityType}, ${ref.entityId}, ${JSON.stringify(block)}, '{}', 'current-parent', 'editor-1')`)
    const version = await fieldsRequestHash({ definitionVersions: { profile: 1 },
      values: { profile: { secret: { configured: false }, title: 'B' } }, blockDocument: block })
    const command = { ref: entry, revisionId: source.id, expectedVersion: version, operationId: 'revision:restore', parentRevisionId: 'content-revision-2' }
    const restored = await restoreFieldsRevision(db, actor, command, options)
    expect(await restoreFieldsRevision(db, actor, command, options)).toEqual(restored)
    expect((await getValues(db, entry)).version).toBe(restored.version)

    expect(restored.revision.id).not.toBe(source.id)
    expect(restored.revision.values).toEqual({ profile: { secret: { configured: false }, title: 'A' } })
    expect(restored.revision.blockDocument).toBeUndefined()
    expect((await getFieldsRevision(db, actor, { ref: entry, revisionId: source.id }, options))?.values).toEqual({ profile: { secret: { configured: true }, title: 'A' } })

    const firstPage = await listFieldsRevisions(db, actor, { ref: entry, limit: 1 }, options)
    expect(firstPage.items).toHaveLength(1)
    expect(firstPage.nextCursor).not.toBeNull()
    const secondPage = await listFieldsRevisions(db, actor, { ref: entry, limit: 1, cursor: firstPage.nextCursor! }, options)
    expect(secondPage.items).toHaveLength(1)
    expect(secondPage.items[0]!.id).not.toBe(firstPage.items[0]!.id)
  })

  it('keeps the D1 exact-node guard below the bind cap for a large entity', async () => {
    const { client, expectedVersion } = await d1RevisionFixture(110)
    const prepared = await prepareCaptureFieldsRevisionD1(client, ref, {
      expectedVersion,
      operationId: 'revision:d1-large',
      parentRevisionId: 'content-revision-large',
    }, context)
    await client.batch(prepared.items)
    expect((await client.execute<{ count: number }>(sql`SELECT COUNT(*) AS count FROM field_revisions`))[0]?.count).toBe(1)
  }, 30_000)

  it('restores the D1 source and its empty block state with a linked undo, guards and replay', async () => {
    const { client, expectedVersion } = await d1RevisionFixture(2)
    const source = await prepareCaptureFieldsRevisionD1(client, ref, {
      expectedVersion, operationId: 'source', parentRevisionId: 'original-parent',
    }, context)
    await client.batch(source.items)
    await client.execute(sql`UPDATE field_value_nodes SET value_text = 'edit' WHERE field_key = 'field0'`)
    const block = { version: 1, roots: [] }
    await client.execute(sql`INSERT INTO field_block_documents
      (entity_type, entity_id, version, document, definition_versions, parent_revision_id, updated_by, updated_at)
      VALUES (${ref.entityType}, ${ref.entityId}, 1, ${JSON.stringify(block)}, '{}', 'current-parent', 'editor-1', '2026-08-25')`)
    const current = await fieldsRequestHash({ definitionVersions: { large: 1 },
      values: { large: { field0: 'edit', field1: 'value-1' } }, blockDocument: block })
    const undo = await prepareCaptureFieldsRevisionD1(client, ref, {
      expectedVersion: current, operationId: 'undo', parentRevisionId: 'undo-parent',
    }, context)
    await client.execute(sql`CREATE TABLE parent_revisions (id TEXT PRIMARY KEY)`)
    await client.execute(sql`INSERT INTO parent_revisions VALUES ('original-parent')`)
    const parent = client.prepare(sql`INSERT INTO parent_revisions VALUES ('undo-parent')`)
    const mutation = {
      expectedVersion: current, operationId: 'restore', parentRevisionId: 'original-parent',
      prepareEvidence: (db: Pick<typeof client, 'prepare'>, source: { parentRevisionId: string }) => [db.prepare(sql`SELECT CASE
        WHEN EXISTS (SELECT 1 FROM parent_revisions WHERE id = ${source.parentRevisionId})
          AND EXISTS (SELECT 1 FROM parent_revisions WHERE id = 'undo-parent')
        THEN 1 ELSE json_extract('parent-unavailable', '$') END AS ok`)],
    }
    const prepared = await prepareRestoreFieldsRevisionD1(client, ref, source.result.id, mutation, context)
    await client.execute(sql`UPDATE field_value_nodes SET value_text = 'new edit' WHERE field_key = 'field0'`)
    await expect(client.batch([parent, ...undo.items, ...prepared.items])).rejects.toSatisfy(isD1BatchError)
    await client.execute(sql`UPDATE field_value_nodes SET value_text = 'edit' WHERE field_key = 'field0'`)
    const last = client.prepare(sql`SELECT json_extract('final-reject', '$')`)
    await expect(client.batch([parent, ...undo.items, ...prepared.items, last])).rejects.toSatisfy(isD1BatchError)
    expect(await client.execute(sql`SELECT id FROM field_revisions`)).toEqual([{ id: source.result.id }])
    expect(await client.execute(sql`SELECT value_text FROM field_value_nodes WHERE field_key = 'field0'`)).toEqual([{ value_text: 'edit' }])
    expect(await client.execute(sql`SELECT version FROM field_block_documents`)).toEqual([{ version: 1 }])
    await client.batch([parent, ...undo.items, ...prepared.items])
    expect(await client.execute(sql`SELECT value_text FROM field_value_nodes WHERE field_key = 'field0'`)).toEqual([{ value_text: 'value-0' }])
    expect(await client.execute(sql`SELECT version FROM field_block_documents`)).toEqual([])
    expect(prepared.result).toMatchObject({ version: expectedVersion, blockDocument: null, revision: { parentRevisionId: 'original-parent' } })

    const replay = await prepareRestoreFieldsRevisionD1(client, ref, source.result.id, mutation, context)
    expect(replay.result).toStrictEqual(prepared.result)
    await client.batch(replay.items)
    await expect(prepareRestoreFieldsRevisionD1(client, ref, source.result.id, mutation, {})).rejects.toMatchObject({ code: 'access-denied' })
    const reverse = await prepareRestoreFieldsRevisionD1(client, ref, undo.result.id, {
      ...mutation, operationId: 'restore-undo', expectedVersion,
      parentRevisionId: 'undo-parent',
    }, context)
    await client.batch(reverse.items)
    expect(reverse.result.blockDocument?.document).toEqual(block)
    expect(reverse.result.revision.parentRevisionId).toBe('undo-parent')
  }, 30_000)

  it('saves and restores a version on D1 with the same calls', async () => {
    const { client, expectedVersion } = await d1RevisionFixture(3)
    const command = { ref: entry, expectedVersion, operationId: 'save', parentRevisionId: 'parent-1' }
    const source = await captureFieldsRevision(client, actor, command, options)
    expect(await captureFieldsRevision(client, actor, command, options)).toEqual(source)
    await client.execute(sql`UPDATE field_value_nodes SET value_text = 'edit' WHERE field_key = 'field0'`)
    const restore = { ref: entry, revisionId: source.id, expectedVersion, operationId: 'back', parentRevisionId: 'parent-2' }
    await expect(restoreFieldsRevision(client, actor, restore, options)).rejects.toMatchObject({ code: 'stale-version' })
    const { version } = await getValues(client, entry)
    const restored = await restoreFieldsRevision(client, actor, { ...restore, expectedVersion: version }, options)
    expect(await getValues(client, entry)).toEqual({ version: restored.version, values: { large: { field0: 'value-0', field1: 'value-1', field2: 'value-2' } } })
    expect(await diffFieldsRevisions(client, actor, { ref: entry, leftRevisionId: source.id, rightRevisionId: restored.revision.id }, options)).toEqual({ valuePaths: [], blockNodes: [] })
  }, 30_000)

  it('re-proves the exact committed receipt and referenced revision in the final D1 batch', async () => {
    const { binding, client, expectedVersion } = await d1RevisionFixture(2)
    const mutation = { expectedVersion, operationId: 'revision:d1-replay', parentRevisionId: 'content-revision-replay' } as const
    const first = await prepareCaptureFieldsRevisionD1(client, ref, mutation, context)
    await client.batch(first.items)

    const receiptRace = await prepareCaptureFieldsRevisionD1(client, ref, mutation, context)
    await binding.prepare("UPDATE fields_operation_receipts SET result=json_set(result,'$.extra',1) WHERE operation_id=?").bind(mutation.operationId).run()
    await expect(client.batch(receiptRace.items)).rejects.toSatisfy(isD1BatchError)
    await binding.prepare('UPDATE fields_operation_receipts SET result=? WHERE operation_id=?').bind(JSON.stringify({ id: first.result.id }), mutation.operationId).run()

    const revisionRace = await prepareCaptureFieldsRevisionD1(client, ref, mutation, context)
    await binding.prepare('UPDATE field_revisions SET created_by=? WHERE id=?').bind('raced-editor', first.result.id).run()
    await expect(client.batch(revisionRace.items)).rejects.toSatisfy(isD1BatchError)
    await binding.prepare('UPDATE field_revisions SET created_by=? WHERE id=?').bind(actor.userId, first.result.id).run()

    const hostSessionRace = await prepareCaptureFieldsRevisionD1(client, ref, mutation, context)
    await binding.prepare('UPDATE field_revisions SET host_session_id=? WHERE id=?').bind('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', first.result.id).run()
    await expect(client.batch(hostSessionRace.items)).rejects.toSatisfy(isD1BatchError)
    await binding.prepare('UPDATE field_revisions SET host_session_id=NULL WHERE id=?').bind(first.result.id).run()

    await binding.prepare('UPDATE field_value_nodes SET value_text=? WHERE entity_type=? AND entity_id=? AND node_id=(SELECT node_id FROM field_value_nodes WHERE entity_type=? AND entity_id=? LIMIT 1)').bind('current-state-drift',ref.entityType,ref.entityId,ref.entityType,ref.entityId).run()
    const exactReplay = await prepareCaptureFieldsRevisionD1(client, ref, mutation, context)
    await expect(client.batch(exactReplay.items)).resolves.toHaveLength(1)
  }, 30_000)

  it('rejects an oversized D1 exact-node guard before preparing a batch', async () => {
    const { client, expectedVersion } = await d1RevisionFixture(10, 110_000)
    await expect(prepareCaptureFieldsRevisionD1(client, ref, { expectedVersion, operationId:'revision:d1-oversized', parentRevisionId:'content-revision-oversized' }, context)).rejects.toMatchObject({ code:'validation', field:'d1BoundValueBytes' })
  }, 30_000)

  it('recognizes lifecycle errors structurally across duplicate installs', () => {
    const duplicateInstallError = Object.freeze({
      name: 'FieldsLifecycleError',
      code: 'stale-version',
      detail: 'current fields version changed',
      message: 'fields lifecycle stale-version: current fields version changed',
    })
    expect(duplicateInstallError).not.toBeInstanceOf(FieldsLifecycleError)
    expect(isFieldsLifecycleError(duplicateInstallError)).toBe(true)
    expect(isFieldsLifecycleError({ ...duplicateInstallError, code: 'invented' })).toBe(false)
    expect(isFieldsLifecycleError({ ...duplicateInstallError, detail: 42 })).toBe(false)
  })
})
