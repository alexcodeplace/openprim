import { sql, type SQLWrapper } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { isD1Client } from '@openprim/db/locking'
import { legacyFieldGroupToFinalDefinition } from '../definitions-pure.js'
import { registerFieldGroups } from '../groups.js'
import type { SimpleFieldDefinition, SimpleFieldGroup } from '../model.js'
import { rowsOf, writeOnce, type FieldsDb } from '../one-write.js'
import { canonicalFieldGroupHash, fieldValueNodes, type FieldsSchema } from '../schema.js'
import { readFlatFieldValues } from '../store.js'
import { FIELDS_RECURSIVE_EAV_MIGRATION_ID, planFieldsRecursiveEavMigration, type MigratedFieldValueNode } from './recursive-eav.js'

export interface MovedFields {
  /** False when there is more to do, which happens on D1 only. Call it again then. */
  done: boolean
  /** How many values this call has copied. */
  moved: number
  /** `group.field` of values that no group in the database or in `groups` describes. They stay where they are. */
  skipped: string[]
}

const CHUNK_BYTES = 500_000
const D1_CHUNKS_PER_CALL = 20

/**
 * Copies what earlier versions saved in `field_values` and `field_groups` to the tables that are used now. Run it once, after
 * `pushSchema`, and give it the groups that are defined in your code. The older tables stay as they are. Running it again
 * does nothing, and values that were saved with `setValues` are never replaced.
 */
export async function moveOldFields(db: FieldsDb, { groups: fromCode = [] }: { groups?: readonly SimpleFieldGroup[] } = {}): Promise<MovedFields> {
  const d1 = isD1Client(db)
  const table = rowsOf(await db.execute(d1
    ? sql`SELECT 1 AS found FROM sqlite_schema WHERE type = 'table' AND name = 'field_values'`
    : sql`SELECT 1 AS found FROM pg_class WHERE oid = to_regclass('field_values')`))
  const steps = table.length === 0 ? [] : rowsOf<{ phase: string; last: string | null }>(await db.execute(sql`
    SELECT phase, last_key AS last FROM fields_migration_checkpoints WHERE migration_id = ${FIELDS_RECURSIVE_EAV_MIGRATION_ID}`))
  if (table.length === 0 || steps.some(({ phase }) => phase === 'complete')) return { done: true, moved: 0, skipped: [] }

  const groups = await oldGroups(db, fromCode)
  await registerFieldGroups(db, groups.filter(({ inCode }) => inCode).map(({ group }) => group))
  await createEditableGroups(db, groups.filter(({ inCode }) => !inCode).map(({ group }) => group))
  const revisions = await savedRevisions(db)

  const skipped = new Set<string>()
  const used = new Map<string, SimpleFieldGroup>()
  const values = (await readFlatFieldValues({ adapter: d1 ? 'd1' : 'postgres', execute: (query) => db.execute(query) })).flatMap((value) => {
    const found = groups.find(({ entityType, names }) => entityType === value.entityType && names.includes(value.groupId))
    if (!found || !revisions.has(found.hash) || !found.group.fields.some(({ key }) => key === value.fieldKey)) {
      skipped.add(`${value.groupId}.${value.fieldKey}`)
      return []
    }
    used.set(found.group.key, found.group)
    return [{ ...value, groupId: found.group.key }]
  })
  const plan = await planFieldsRecursiveEavMigration(values, [...used.values()])

  const revisionOf = new Map(groups.map(({ group, hash }) => [group.key, revisions.get(hash)]))
  const nodes = plan.nodes.map((node) => ({ ...node, definitionRevision: revisionOf.get(node.groupKey) ?? node.definitionRevision }))
  const chunks = inChunks(nodes)
  const from = Number(steps.find(({ phase }) => phase === 'copying')?.last ?? 0)
  const to = d1 ? Math.min(from + D1_CHUNKS_PER_CALL, chunks.length) : chunks.length
  let moved = 0
  for (let index = from; index < to; index++) moved += await copy(db, chunks[index]!, index + 1, plan.source)
  if (to < chunks.length) return { done: false, moved, skipped: [...skipped] }

  await db.execute(sql`INSERT INTO fields_migration_checkpoints
    (migration_id, adapter, phase, batch_ordinal, version, last_key, source_count, target_count, source_hash, target_hash, created_at, updated_at)
    VALUES (${plan.migrationId}, ${d1 ? 'd1' : 'postgres'}, 'complete', 0, 1, ${plan.source.lastKey}, ${plan.source.count}, ${plan.target.count},
      ${plan.source.hash}, ${plan.target.hash}, ${new Date().toISOString()}, ${new Date().toISOString()}) ON CONFLICT DO NOTHING`)
  return { done: true, moved, skipped: [...skipped] }
}

interface OldGroup {
  readonly entityType: string
  /** What the values call it: its key, or its id in the older table. */
  readonly names: readonly string[]
  readonly group: SimpleFieldGroup
  readonly hash: string
  readonly inCode: boolean
}

async function oldGroups(db: FieldsDb, fromCode: readonly SimpleFieldGroup[]): Promise<OldGroup[]> {
  const rows = rowsOf<{ id: string; entityType: string; subType: string | null; key: string; label: string; fields: unknown; position: number }>(await db.execute(sql`
    SELECT id, entity_type AS "entityType", sub_type AS "subType", key, label, fields, position FROM field_groups ORDER BY entity_type, key`))
  const inDatabase = rows.map((row) => ({
    id: row.id,
    group: {
      key: row.key, label: row.label, location: { entityType: row.entityType, ...(row.subType === null ? {} : { subType: row.subType }) },
      fields: (typeof row.fields === 'string' ? JSON.parse(row.fields) : row.fields) as SimpleFieldDefinition[], position: Number(row.position),
    } satisfies SimpleFieldGroup,
  }))
  const same = (a: SimpleFieldGroup, b: SimpleFieldGroup) => a.key === b.key && a.location.entityType === b.location.entityType
  const all = [
    ...fromCode.map((group) => ({ group, id: inDatabase.find((other) => same(other.group, group))?.id, inCode: true })),
    ...inDatabase.filter(({ group }) => !fromCode.some((other) => same(other, group))).map(({ group, id }) => ({ group, id, inCode: false })),
  ]
  return Promise.all(all.map(async ({ group, id, inCode }) => {
    const { entityType } = group.location
    // Two kinds of records could each have a group with this key. Now a key belongs to one group.
    const shared = all.some((other) => other.group.key === group.key && other.group.location.entityType !== entityType)
    const named = shared ? { ...group, key: `${entityType}_${group.key}`.toLowerCase().replace(/[^a-z0-9_]/g, '_') } : group
    return { entityType, names: id === undefined ? [group.key] : [group.key, id], group: named, hash: await canonicalFieldGroupHash(legacyFieldGroupToFinalDefinition(named)), inCode }
  }))
}

/** Groups that people made in a screen of yours stay editable there. */
async function createEditableGroups(db: FieldsDb, groups: readonly SimpleFieldGroup[]): Promise<void> {
  for (const group of groups) {
    const definition = legacyFieldGroupToFinalDefinition(group), hash = await canonicalFieldGroupHash(definition)
    const json = JSON.stringify(definition), now = new Date().toISOString()
    await writeOnce(db, 'definitions', async (reader) => {
      const found = rowsOf(await reader.execute(sql`SELECT 1 AS found FROM field_group_definitions WHERE key = ${group.key}`))
      return {
        checks: [sql`NOT EXISTS (SELECT 1 FROM field_group_definitions WHERE key = ${group.key})`],
        writes: found.length > 0 ? [] : [
          sql`INSERT INTO field_definition_versions (group_key, revision, canonical_hash, definition, origin, created_at)
            VALUES (${group.key}, 1, ${hash}, ${json}, 'db', ${now})`,
          sql`INSERT INTO field_group_definitions (key, origin, version, active, current_revision, canonical_hash, definition, created_at, updated_at)
            VALUES (${group.key}, 'db', 1, true, 1, ${hash}, ${json}, ${now}, ${now})`,
        ],
        result: undefined,
      }
    })
  }
}

/** The revision by the hash of a definition. The key of a group is part of what is hashed. */
async function savedRevisions(db: FieldsDb): Promise<Map<string, number>> {
  const rows = rowsOf<{ hash: string; revision: number }>(await db.execute(sql`SELECT canonical_hash AS hash, revision FROM field_definition_versions ORDER BY revision`))
  return new Map(rows.map(({ hash, revision }) => [hash, Number(revision)]))
}

function inChunks(nodes: readonly MigratedFieldValueNode[]): MigratedFieldValueNode[][] {
  const chunks: MigratedFieldValueNode[][] = []
  let bytes = Infinity
  for (const node of nodes) {
    const size = JSON.stringify(node).length
    if (bytes + size > CHUNK_BYTES) {
      chunks.push([])
      bytes = 0
    }
    chunks.at(-1)!.push(node)
    bytes += size
  }
  return chunks
}

async function copy(db: FieldsDb, chunk: readonly MigratedFieldValueNode[], done: number, source: { count: number; hash: string }): Promise<number> {
  return writeOnce(db, 'move', async (reader) => {
    const saved = new Set(rowsOf<{ record: string }>(await reader.execute(sql`
      SELECT DISTINCT entity_type || ' ' || entity_id || ' ' || group_key AS record FROM field_value_nodes WHERE legacy_source_hash IS NULL`)).map(({ record }) => record))
    const nodes = chunk.filter((node) => !saved.has(`${node.entityType} ${node.entityId} ${node.groupKey}`))
    const now = new Date()
    const writes: SQLWrapper[] = nodes.length === 0 ? [] : [isD1Client(db) ? insertAsJson(nodes, now) : (db as Querier<FieldsSchema>).insert(fieldValueNodes)
      .values(nodes.map((node) => ({
        ...node, legacySourceIds: [...node.legacySourceIds], valueNumber: node.valueNumber === null ? null : String(node.valueNumber), createdAt: now, updatedAt: now,
      }))).onConflictDoNothing()]
    writes.push(sql`INSERT INTO fields_migration_checkpoints
      (migration_id, adapter, phase, batch_ordinal, version, last_key, source_count, source_hash, created_at, updated_at)
      VALUES (${FIELDS_RECURSIVE_EAV_MIGRATION_ID}, ${isD1Client(db) ? 'd1' : 'postgres'}, 'copying', 0, 1, ${String(done)}, ${source.count}, ${source.hash},
        ${now.toISOString()}, ${now.toISOString()})
      ON CONFLICT (migration_id, adapter, phase, batch_ordinal) DO UPDATE SET last_key = excluded.last_key, updated_at = excluded.updated_at`)
    return { checks: [], writes, result: nodes.length }
  })
}

const insertAsJson = (nodes: readonly MigratedFieldValueNode[], now: Date) => {
  const read = (field: keyof MigratedFieldValueNode) => sql`json_extract(value, ${sql.raw(`'$.${field}'`)})`
  const fields = ['nodeId', 'entityType', 'entityId', 'groupKey', 'definitionRevision', 'fieldKey', 'path', 'nodeKind', 'ordinal', 'isNull',
    'valueText', 'valueNumber', 'valueBoolean', 'valueDateTime', 'valueRef', 'valueJson', 'legacySourceIds', 'legacySourceHash'] as const
  return sql`INSERT INTO field_value_nodes (node_id, entity_type, entity_id, group_key, definition_revision, field_key, path, node_kind, ordinal, is_null,
      value_text, value_number, value_boolean, value_date_time, value_ref, value_json, legacy_source_ids, legacy_source_hash, created_at, updated_at)
    SELECT ${sql.join(fields.map(read), sql`, `)}, ${now.toISOString()}, ${now.toISOString()} FROM json_each(${JSON.stringify(nodes)}) WHERE true
    ON CONFLICT DO NOTHING`
}
