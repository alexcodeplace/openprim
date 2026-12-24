import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { isD1Client } from '@openprim/db/locking'
import { FieldsLifecycleError } from '../definition-lifecycle.js'
import { legacyFieldGroupToFinalDefinition } from '../definitions-pure.js'
import { registerFieldGroups } from '../groups.js'
import type { SimpleFieldDefinition, SimpleFieldGroup } from '../model.js'
import { inTransaction, inTurn, rowsOf, writeOnce, type FieldsDb, type Reader } from '../one-write.js'
import { canonicalFieldGroupHash, fieldValueNodes, parseFieldGroupDefinition, type FieldsSchema } from '../schema.js'
import { readFlatFieldValues } from '../store.js'
import { hasOldTables } from './old-tables.js'
import { canonicalFieldsMigrationHash, FIELDS_RECURSIVE_EAV_MIGRATION_ID, planFieldsRecursiveEavMigration, type MigratedFieldValueNode } from './recursive-eav.js'

export interface MovedFields {
  /** False when there is more to do, which happens on D1 only. Call it again then. */
  done: boolean
  /** How many values this call has copied. */
  moved: number
  /** The values that you named in `leave`. They are only in the older table. */
  skipped: string[]
}

export interface MoveOldFieldsOptions {
  /** The groups that are defined in your code. */
  groups?: readonly SimpleFieldGroup[]
  /** `group.field` of values that you don't need any more, because their group or field is gone. */
  leave?: readonly string[]
}

const CHUNK_BYTES = 500_000
const D1_CHUNKS_PER_CALL = 10
/** D1 takes 2 MB for one value, and a statement gets the nodes as one. */
const D1_JSON_BYTES = 1_000_000

/**
 * Copies what earlier versions saved in `field_values` and `field_groups` to the tables that are used now. Run it once, after
 * `pushSchema`, when the earlier version of your app has stopped. Until it is done, reading and saving values throws. The older
 * tables stay as they are, and running it again does nothing.
 *
 * It throws before it copies anything when a value belongs to a group or field that it can't find: add the group to `groups`, or
 * name the value in `leave`.
 */
export async function moveOldFields(db: FieldsDb, options: MoveOldFieldsOptions = {}): Promise<MovedFields> {
  if (isD1Client(db)) return move(db, options)
  return inTransaction(db, async (tx) => {
    // Two servers that start at the same moment take turns, and the second one finds nothing to do.
    await inTurn(tx, 'definitions')
    return move(tx as unknown as FieldsDb, options)
  })
}

async function move(db: FieldsDb, { groups: fromCode = [], leave = [] }: MoveOldFieldsOptions): Promise<MovedFields> {
  const d1 = isD1Client(db)
  if (!await hasOldTables(db, d1)) return { done: true, moved: 0, skipped: [] }

  const groups = await oldGroups(db, fromCode)
  await registerFieldGroups(db, groups.filter(({ inCode }) => inCode).map(({ group }) => group))
  await createEditableGroups(db, groups.filter(({ inCode }) => !inCode).map(({ group }) => group))
  const revisions = await savedRevisions(db)

  const unknown = new Set<string>()
  const used = new Map<string, SimpleFieldGroup>()
  const values = (await readFlatFieldValues({ adapter: d1 ? 'd1' : 'postgres', execute: (query) => db.execute(query) })).flatMap((value) => {
    const found = groups.find(({ entityType, names }) => entityType === value.entityType && names.includes(value.groupId))
    if (!found || !revisions.has(found.hash) || !found.group.fields.some(({ key }) => key === value.fieldKey)) {
      unknown.add(`${value.groupId}.${value.fieldKey}`)
      return []
    }
    used.set(found.group.key, found.group)
    return [{ ...value, groupId: found.group.key }]
  })
  const missing = [...unknown].filter((name) => !leave.includes(name))
  if (missing.length > 0) {
    throw new FieldsLifecycleError('validation', `no group describes these older values: ${missing.join(', ')}. Add the group to "groups", or name them in "leave"`, 'groups')
  }
  const skipped = [...unknown]
  const plan = await planFieldsRecursiveEavMigration(values, [...used.values()])

  const revisionOf = new Map(groups.map(({ group, hash }) => [group.key, revisions.get(hash)]))
  const nodes = plan.nodes.map((node) => ({ ...node, definitionRevision: revisionOf.get(node.groupKey) ?? node.definitionRevision }))
  const chunks = inChunks(nodes)
  const nodesHash = await canonicalFieldsMigrationHash(nodes)

  /** How far it is, as `chunks:hash`. With other groups or other values, the chunks are others too, and it starts again. */
  const progress = sql`(SELECT last_key || ':' || target_hash FROM fields_migration_checkpoints
    WHERE migration_id = ${plan.migrationId} AND phase = 'copying' AND batch_ordinal = 0)`
  const readProgress = async (reader: Reader) => rowsOf<{ progress: string | null }>(await reader.execute(sql`SELECT ${progress} AS progress`))[0]?.progress ?? ''
  let at = await readProgress(db)
  const [last, hash] = at.split(':')
  const goesOn = hash === nodesHash
  let moved = 0

  for (let index = goesOn ? Number(last) : 0, calls = 0; ; index++, calls++) {
    if (calls === D1_CHUNKS_PER_CALL && d1) return { done: false, moved, skipped }
    const chunk = chunks[index] ?? [], isLast = index + 1 >= chunks.length, next = `${index + 1}:${nodesHash}`
    const copied = await writeOnce<number | null>(db, 'definitions', async (reader) => {
      if (await readProgress(reader) !== at || !await hasOldTables(reader, d1)) return { checks: [], writes: [], result: null }
      const saved = new Set(rowsOf<RecordGroup>(await reader.execute(sql`SELECT DISTINCT entity_type AS "entityType", entity_id AS "entityId", group_key AS "groupKey"
        FROM field_value_nodes WHERE legacy_source_hash IS NULL`)).map(recordGroup))
      const wanted = chunk.filter((node) => !saved.has(recordGroup(node)))
      return {
        checks: [sql`COALESCE(${progress}, '') = ${at}`],
        writes: [
          ...(at !== '' && index === 0 ? [sql`DELETE FROM field_value_nodes WHERE legacy_source_hash IS NOT NULL`] : []),
          ...inserts(db, wanted),
          checkpoint('copying', { ...plan.source, lastKey: String(index + 1) }, { count: nodes.length, hash: nodesHash }, d1),
          ...(isLast ? [checkpoint('complete', plan.source, { count: nodes.length, hash: nodesHash }, d1)] : []),
        ],
        result: wanted.length,
      }
    })
    // Another call is doing the same.
    if (copied === null) return { done: !await hasOldTables(db, d1), moved, skipped }
    moved += copied
    at = next
    if (isLast) return { done: true, moved, skipped }
  }
}

function checkpoint(phase: 'copying' | 'complete', source: { count: number; hash: string; lastKey: string | null }, target: { count: number; hash: string }, d1: boolean): SQL {
  const now = new Date().toISOString()
  return sql`INSERT INTO fields_migration_checkpoints
    (migration_id, adapter, phase, batch_ordinal, version, last_key, source_count, target_count, source_hash, target_hash, created_at, updated_at)
    VALUES (${FIELDS_RECURSIVE_EAV_MIGRATION_ID}, ${d1 ? 'd1' : 'postgres'}, ${phase}, 0, 1, ${source.lastKey}, ${source.count}, ${target.count},
      ${source.hash}, ${target.hash}, ${now}, ${now})
    ON CONFLICT (migration_id, adapter, phase, batch_ordinal) DO UPDATE SET last_key = excluded.last_key, source_count = excluded.source_count,
      target_count = excluded.target_count, source_hash = excluded.source_hash, target_hash = excluded.target_hash, updated_at = excluded.updated_at`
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
    const own = `${entityType}_${group.key}`.toLowerCase().replace(/[^a-z0-9_]/g, '_')
    const named = shared ? { ...group, key: /^[a-z]/.test(own) ? own : `g${own}` } : group
    return { entityType, names: id === undefined ? [group.key] : [group.key, id], group: named, hash: await canonicalFieldGroupHash(fullDefinition(named)), inCode }
  }))
}

/** Throws when a group can't be written that way, before anything is saved. */
const fullDefinition = (group: SimpleFieldGroup) => parseFieldGroupDefinition(legacyFieldGroupToFinalDefinition(group))

/** Groups that people made in a screen of yours stay editable there. */
async function createEditableGroups(db: FieldsDb, groups: readonly SimpleFieldGroup[]): Promise<void> {
  for (const group of groups) {
    const definition = fullDefinition(group), hash = await canonicalFieldGroupHash(definition)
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

type RecordGroup = Pick<MigratedFieldValueNode, 'entityType' | 'entityId' | 'groupKey'>
const recordGroup = ({ entityType, entityId, groupKey }: RecordGroup): string => JSON.stringify([entityType, entityId, groupKey])

/** All values that a record has in a group stay together, so nobody sees half of them. */
function inChunks(nodes: readonly MigratedFieldValueNode[]): MigratedFieldValueNode[][] {
  const together = new Map<string, MigratedFieldValueNode[]>()
  for (const node of nodes) {
    const key = recordGroup(node), others = together.get(key)
    if (others) others.push(node)
    else together.set(key, [node])
  }
  return byBytes([...together.values()], CHUNK_BYTES).map((parts) => parts.flat())
}

/** Fills each part up to the limit. Something that is larger by itself gets a part of its own. */
function byBytes<T>(items: readonly T[], limit: number): T[][] {
  const parts: T[][] = []
  let bytes = Infinity
  for (const item of items) {
    const size = bytesOf(item)
    if (bytes + size > limit) {
      parts.push([])
      bytes = 0
    }
    parts.at(-1)!.push(item)
    bytes += size
  }
  return parts
}

const bytesOf = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).byteLength

function inserts(db: FieldsDb, nodes: readonly MigratedFieldValueNode[]): SQLWrapper[] {
  const now = new Date()
  if (nodes.length === 0) return []
  if (isD1Client(db)) {
    return byBytes(nodes, D1_JSON_BYTES).map((part) => part.length === 1 && bytesOf(part[0]) > D1_JSON_BYTES ? insertOne(part[0]!, now) : insertAsJson(part, now))
  }
  return [(db as Querier<FieldsSchema>).insert(fieldValueNodes).values(nodes.map((node) => ({
    ...node, legacySourceIds: [...node.legacySourceIds], valueNumber: node.valueNumber === null ? null : String(node.valueNumber), createdAt: now, updatedAt: now,
  }))).onConflictDoNothing()]
}

const NODE_FIELDS = ['nodeId', 'entityType', 'entityId', 'groupKey', 'definitionRevision', 'fieldKey', 'path', 'nodeKind', 'ordinal', 'isNull',
  'valueText', 'valueNumber', 'valueBoolean', 'valueDateTime', 'valueRef', 'valueJson', 'legacySourceIds', 'legacySourceHash'] as const
const insertInto = sql`INSERT INTO field_value_nodes (node_id, entity_type, entity_id, group_key, definition_revision, field_key, path, node_kind, ordinal, is_null,
  value_text, value_number, value_boolean, value_date_time, value_ref, value_json, legacy_source_ids, legacy_source_hash, created_at, updated_at)`

/** SQLite would shorten a number with many digits, so it goes as text. */
const forD1 = (node: MigratedFieldValueNode) => ({ ...node, valueNumber: node.valueNumber === null ? null : String(node.valueNumber) })

const insertAsJson = (nodes: readonly MigratedFieldValueNode[], now: Date): SQL => sql`${insertInto}
  SELECT ${sql.join(NODE_FIELDS.map((field) => sql`json_extract(value, ${sql.raw(`'$.${field}'`)})`), sql`, `)}, ${now.toISOString()}, ${now.toISOString()}
  FROM json_each(${JSON.stringify(nodes.map(forD1))}) WHERE true ON CONFLICT DO NOTHING`

function insertOne(node: MigratedFieldValueNode, now: Date): SQL {
  const values = { ...forD1(node), legacySourceIds: JSON.stringify(node.legacySourceIds) }
  return sql`${insertInto} VALUES (${sql.join(NODE_FIELDS.map((field) => sql`${values[field]}`), sql`, `)}, ${now.toISOString()}, ${now.toISOString()}) ON CONFLICT DO NOTHING`
}
