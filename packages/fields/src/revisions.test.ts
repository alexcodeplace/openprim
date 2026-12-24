import { afterEach, describe, expect, it } from 'vitest'
import { Miniflare } from 'miniflare'
import { sql } from 'drizzle-orm'
import { createD1Client } from '@openprim/db/sqlite/d1'
import { makePgHarness } from './pg-harness.js'
import { canonicalFieldGroupHash, type FieldGroup } from './schema.js'
import { fieldsRecursiveEavForwardMigrationSql } from './migrations/recursive-eav.js'
import { fieldsRequestHash, FieldsLifecycleError } from './definition-lifecycle.js'
import {
  captureFieldsRevision,
  diffFieldsRevisions,
  fieldsRuntimeMigrationSql,
  isFieldsLifecycleError,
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
    expect(firstPage.nextCursor).toEqual(expect.any(String))
    expect(await listFieldsRevisions(db, actor, { ref: entry, limit: 1, cursor: null }, options)).toEqual(firstPage)
    for (const cursor of ['x', `2026-02-30T00:00:00.000Z|${source.id}`]) {
      await expect(listFieldsRevisions(db, actor, { ref: entry, limit: 1, cursor }, options)).rejects.toMatchObject({ code: 'validation', field: 'cursor' })
    }
    const secondPage = await listFieldsRevisions(db, actor, { ref: entry, limit: 1, cursor: firstPage.nextCursor! }, options)
    expect(secondPage.items).toHaveLength(1)
    expect(secondPage.items[0]!.id).not.toBe(firstPage.items[0]!.id)
  })

  it('saves a large record on D1', async () => {
    const { client, expectedVersion } = await d1RevisionFixture(110)
    await captureFieldsRevision(client, actor, { ref: entry, expectedVersion, operationId: 'revision:d1-large', parentRevisionId: 'content-revision-large' }, options)
    expect((await client.execute<{ count: number }>(sql`SELECT COUNT(*) AS count FROM field_revisions`))[0]?.count).toBe(1)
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

  it('keeps and restores more than D1 takes in one value', async () => {
    const { client, expectedVersion } = await d1RevisionFixture(10, 110_000)
    const command = { ref: entry, expectedVersion, operationId: 'revision:d1-more', parentRevisionId: 'content-revision-more' }
    const { id } = await captureFieldsRevision(client, actor, command, options)
    const restored = await restoreFieldsRevision(client, actor, { ...command, operationId: 'restore:d1-more', revisionId: id }, options)
    expect((await getValues(client, entry)).version).toBe(restored.version)
  }, 30_000)

  it('refuses to keep a version that is too large for D1', async () => {
    const { client, expectedVersion } = await d1RevisionFixture(10, 200_000)
    await expect(captureFieldsRevision(client, actor, { ref: entry, expectedVersion, operationId: 'revision:d1-oversized', parentRevisionId: 'content-revision-oversized' }, options)).rejects.toMatchObject({ code: 'too-large', publicError: { code: 'FIELDS_TOO_BIG', status: 413 } })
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
