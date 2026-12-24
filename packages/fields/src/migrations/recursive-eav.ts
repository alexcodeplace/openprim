import type { SimpleFieldDefinition, SimpleFieldGroup } from '../model.js'
import {
  materializeLegacyFieldDefinitionVersion,
  type FieldDefinitionReference,
} from '../definitions-pure.js'
import type {
  FieldDefinitionVersion,
  FieldsMigrationAdapter,
  FieldStorageValue,
  FieldValueNodeRow,
  FlatFieldValue,
} from '../schema.js'

export const FIELDS_RECURSIVE_EAV_MIGRATION_ID = 'fields-recursive-eav-v1' as const

export interface FieldsMigrationCorpusCheckpoint {
  readonly count: number
  readonly hash: string
  readonly lastKey: string | null
}

export interface MigratedFieldValueNode extends FieldValueNodeRow {
  readonly legacySourceIds: readonly string[]
  readonly legacySourceHash: string
}

export interface FieldsRecursiveEavMigrationPlan {
  readonly migrationId: typeof FIELDS_RECURSIVE_EAV_MIGRATION_ID
  readonly source: FieldsMigrationCorpusCheckpoint
  readonly target: FieldsMigrationCorpusCheckpoint
  readonly definitions: readonly FieldDefinitionVersion[]
  readonly definitionRefs: readonly FieldDefinitionReference[]
  readonly nodes: readonly MigratedFieldValueNode[]
}

function canonicalJson(value: unknown): string {
  if (value === null) return 'null'
  if (value instanceof Date) return JSON.stringify(value.toISOString())
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('fields migration data cannot contain non-finite numbers')
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(',')}}`
  }
  throw new TypeError(`unsupported fields migration value: ${typeof value}`)
}

export async function canonicalFieldsMigrationHash(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(value))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function plainFlatRow(row: FlatFieldValue): Record<string, unknown> {
  return {
    id: row.id,
    entityType: row.entityType,
    entityId: row.entityId,
    groupId: row.groupId,
    fieldKey: row.fieldKey,
    ordinal: row.ordinal,
    valueText: row.valueText,
    valueNum: row.valueNum,
    valueBool: row.valueBool,
    valueDate: row.valueDate?.toISOString() ?? null,
    refType: row.refType,
    refId: row.refId,
    refMeta: row.refMeta,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export async function snapshotFlatFieldsCorpus(
  values: readonly FlatFieldValue[],
): Promise<FieldsMigrationCorpusCheckpoint> {
  const sorted = [...values].sort((left, right) => left.id.localeCompare(right.id))
  return Object.freeze({
    count: sorted.length,
    hash: await canonicalFieldsMigrationHash(sorted.map(plainFlatRow)),
    lastKey: sorted.at(-1)?.id ?? null,
  })
}

export function escapeFieldPathSegment(value: string): string {
  return value.replaceAll('~', '~0').replaceAll('/', '~1')
}

export function fieldPath(fieldKey: string): string {
  return `/f:${escapeFieldPathSegment(fieldKey)}`
}

async function deterministicUuid(seed: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed)))
  const bytes = digest.slice(0, 16)
  bytes[6] = (bytes[6]! & 0x0f) | 0x50
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function legacyFieldMap(groups: readonly SimpleFieldGroup[]): ReadonlyMap<string, SimpleFieldDefinition> {
  const map = new Map<string, SimpleFieldDefinition>()
  for (const group of groups) {
    for (const field of group.fields) map.set(`${group.key}\u0000${field.key}`, field)
  }
  return map
}

function oneLane(row: FlatFieldValue):
  | { lane: 'text'; value: string }
  | { lane: 'number'; value: string }
  | { lane: 'boolean'; value: boolean }
  | { lane: 'dateTime'; value: string }
  | { lane: 'ref'; value: string } {
  if (row.valueText !== null) return { lane: 'text', value: row.valueText }
  if (row.valueNum !== null) return { lane: 'number', value: row.valueNum }
  if (row.valueBool !== null) return { lane: 'boolean', value: row.valueBool }
  if (row.valueDate !== null) return { lane: 'dateTime', value: row.valueDate.toISOString() }
  if (row.refType !== null && row.refId !== null) {
    return {
      lane: 'ref',
      value: canonicalJson({ entityType: row.refType, entityId: row.refId, meta: row.refMeta }),
    }
  }
  throw new TypeError(`flat field value ${row.id} does not contain exactly one legacy lane`)
}

function isLegacyMultiple(field: SimpleFieldDefinition | undefined): boolean {
  if (!field) return false
  return (field.type === 'select' || field.type === 'media' || field.type === 'relationship') && field.multiple === true
}

function valueJsonForRows(rows: readonly FlatFieldValue[]): string {
  return canonicalJson(rows.map((row) => {
    const lane = oneLane(row)
    return {
      legacyId: row.id,
      ordinal: row.ordinal,
      lane: lane.lane,
      value: lane.value,
    }
  }))
}

async function projectNode(
  rows: readonly FlatFieldValue[],
  siblingOrdinal: number,
  field: SimpleFieldDefinition | undefined,
): Promise<MigratedFieldValueNode> {
  const first = rows[0]
  if (!first) throw new TypeError('cannot project an empty field-value group')
  const sorted = [...rows].sort((left, right) => left.ordinal - right.ordinal || left.id.localeCompare(right.id))
  const legacySourceIds = Object.freeze(sorted.map((row) => row.id))
  const legacySourceHash = await canonicalFieldsMigrationHash(sorted.map(plainFlatRow))
  const path = fieldPath(first.fieldKey)
  const nodeId = await deterministicUuid([
    FIELDS_RECURSIVE_EAV_MIGRATION_ID,
    first.entityType,
    first.entityId,
    first.groupId,
    path,
  ].join('\u0000'))

  const base = {
    nodeId,
    entityType: first.entityType,
    entityId: first.entityId,
    groupKey: first.groupId,
    definitionRevision: 1,
    fieldKey: first.fieldKey,
    path,
    parentNodeId: null,
    rowId: null,
    layoutKey: null,
    nodeKind: 'leaf' as const,
    ordinal: siblingOrdinal,
    isNull: false,
    valueText: null,
    valueNumber: null,
    valueBoolean: null,
    valueDateTime: null,
    valueRef: null,
    valueJson: null,
    legacySourceIds,
    legacySourceHash,
  }

  if (sorted.length > 1 || isLegacyMultiple(field)) {
    return Object.freeze({ ...base, valueJson: valueJsonForRows(sorted) })
  }

  const lane = oneLane(sorted[0]!)
  switch (lane.lane) {
    case 'text': return Object.freeze({ ...base, valueText: lane.value })
    case 'number': {
      const valueNumber = Number(lane.value)
      if (!Number.isFinite(valueNumber)) throw new TypeError(`flat numeric field value ${sorted[0]!.id} is not finite`)
      return Object.freeze({ ...base, valueNumber })
    }
    case 'boolean': return Object.freeze({ ...base, valueBoolean: lane.value })
    case 'dateTime': return Object.freeze({ ...base, valueDateTime: lane.value })
    case 'ref': return Object.freeze({ ...base, valueRef: lane.value })
  }
}

function assertCompleteLegacyGroups(
  groups: readonly SimpleFieldGroup[],
  values: readonly FlatFieldValue[],
): void {
  const groupFields = new Map(groups.map((group) => [
    group.key,
    new Set(group.fields.map((field) => field.key)),
  ]))
  for (const value of values) {
    const fields = groupFields.get(value.groupId)
    if (!fields) {
      throw new TypeError(`flat field value ${value.id} references missing group ${value.groupId}`)
    }
    if (!fields.has(value.fieldKey)) {
      throw new TypeError(`flat field value ${value.id} references missing historical field ${value.groupId}.${value.fieldKey}`)
    }
  }
}

export async function planFieldsRecursiveEavMigration(
  values: readonly FlatFieldValue[],
  groups: readonly SimpleFieldGroup[],
): Promise<FieldsRecursiveEavMigrationPlan> {
  assertCompleteLegacyGroups(groups, values)
  const source = await snapshotFlatFieldsCorpus(values)
  const definitions = Object.freeze(await Promise.all(
    [...groups]
      .sort((left, right) => left.key.localeCompare(right.key))
      .map((group) => materializeLegacyFieldDefinitionVersion(group, 'db')),
  ))
  const fields = legacyFieldMap(groups)
  const fieldOrder = new Map<string, number>()
  for (const group of groups) {
    group.fields.forEach((field, index) => fieldOrder.set(`${group.key}\u0000${field.key}`, index))
  }

  const grouped = new Map<string, FlatFieldValue[]>()
  for (const value of values) {
    const key = [value.entityType, value.entityId, value.groupId, value.fieldKey].join('\u0000')
    const bucket = grouped.get(key) ?? []
    bucket.push(value)
    grouped.set(key, bucket)
  }

  const buckets = [...grouped.values()].sort((left, right) => {
    const a = left[0]!
    const b = right[0]!
    return a.entityType.localeCompare(b.entityType)
      || a.entityId.localeCompare(b.entityId)
      || a.groupId.localeCompare(b.groupId)
      || (fieldOrder.get(`${a.groupId}\u0000${a.fieldKey}`)! - fieldOrder.get(`${b.groupId}\u0000${b.fieldKey}`)!)
      || a.fieldKey.localeCompare(b.fieldKey)
  })

  const nodes: MigratedFieldValueNode[] = []
  for (const bucket of buckets) {
    const first = bucket[0]!
    const siblingOrdinal = fieldOrder.get(`${first.groupId}\u0000${first.fieldKey}`)!
    nodes.push(await projectNode(bucket, siblingOrdinal, fields.get(`${first.groupId}\u0000${first.fieldKey}`)))
  }

  const definitionRefs = Object.freeze(definitions.map((definition) => Object.freeze({
    groupKey: definition.groupKey,
    revision: definition.revision,
  })))
  const target = Object.freeze({
    count: nodes.length,
    hash: await canonicalFieldsMigrationHash(nodes),
    lastKey: nodes.at(-1)?.nodeId ?? null,
  })

  return Object.freeze({
    migrationId: FIELDS_RECURSIVE_EAV_MIGRATION_ID,
    source,
    target,
    definitions,
    definitionRefs,
    nodes: Object.freeze(nodes),
  })
}

function postgresDefinitionTables(): readonly string[] {
  return [
    `CREATE TABLE IF NOT EXISTS field_group_definitions (
      key text PRIMARY KEY, origin text NOT NULL, version integer NOT NULL DEFAULT 1 CHECK (version > 0),
      active boolean NOT NULL DEFAULT true, current_revision integer NOT NULL DEFAULT 1 CHECK (current_revision > 0),
      canonical_hash text NOT NULL, definition jsonb NOT NULL, shadowed_db_version integer, host_session_id text,
      created_at timestamptz(3) NOT NULL DEFAULT NOW(), updated_at timestamptz(3) NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS field_definition_versions (
      group_key text NOT NULL, revision integer NOT NULL CHECK (revision > 0), canonical_hash text NOT NULL,
      definition jsonb NOT NULL, origin text NOT NULL, host_session_id text,
      created_at timestamptz(3) NOT NULL DEFAULT NOW(), PRIMARY KEY (group_key, revision)
    )`,
    `CREATE TABLE IF NOT EXISTS field_options_definitions (
      key text PRIMARY KEY, origin text NOT NULL, version integer NOT NULL DEFAULT 1 CHECK (version > 0),
      active boolean NOT NULL DEFAULT true, current_revision integer NOT NULL DEFAULT 1 CHECK (current_revision > 0),
      canonical_hash text NOT NULL, definition jsonb NOT NULL, shadowed_db_version integer, host_session_id text,
      created_at timestamptz(3) NOT NULL DEFAULT NOW(), updated_at timestamptz(3) NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS field_options_definition_versions (
      options_key text NOT NULL, revision integer NOT NULL CHECK (revision > 0), canonical_hash text NOT NULL,
      definition jsonb NOT NULL, origin text NOT NULL, host_session_id text,
      created_at timestamptz(3) NOT NULL DEFAULT NOW(), PRIMARY KEY (options_key, revision)
    )`,
    `CREATE TABLE IF NOT EXISTS field_block_definitions (
      key text PRIMARY KEY, origin text NOT NULL, version integer NOT NULL DEFAULT 1 CHECK (version > 0),
      active boolean NOT NULL DEFAULT true, current_revision integer NOT NULL DEFAULT 1 CHECK (current_revision > 0),
      canonical_hash text NOT NULL, definition jsonb NOT NULL, shadowed_db_version integer, host_session_id text,
      created_at timestamptz(3) NOT NULL DEFAULT NOW(), updated_at timestamptz(3) NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS field_block_definition_versions (
      block_key text NOT NULL, revision integer NOT NULL CHECK (revision > 0), canonical_hash text NOT NULL,
      definition jsonb NOT NULL, origin text NOT NULL, host_session_id text,
      created_at timestamptz(3) NOT NULL DEFAULT NOW(), PRIMARY KEY (block_key, revision)
    )`,
  ]
}

function d1DefinitionTables(): readonly string[] {
  const current = (table: string) => `CREATE TABLE IF NOT EXISTS ${table} (
    key TEXT PRIMARY KEY, origin TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)), current_revision INTEGER NOT NULL DEFAULT 1 CHECK (current_revision > 0),
    canonical_hash TEXT NOT NULL, definition TEXT NOT NULL, shadowed_db_version INTEGER, host_session_id TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`
  const version = (table: string, key: string) => `CREATE TABLE IF NOT EXISTS ${table} (
    ${key} TEXT NOT NULL, revision INTEGER NOT NULL CHECK (revision > 0), canonical_hash TEXT NOT NULL,
    definition TEXT NOT NULL, origin TEXT NOT NULL, host_session_id TEXT, created_at TEXT NOT NULL,
    PRIMARY KEY (${key}, revision)
  )`
  return [
    current('field_group_definitions'),
    version('field_definition_versions', 'group_key'),
    current('field_options_definitions'),
    version('field_options_definition_versions', 'options_key'),
    current('field_block_definitions'),
    version('field_block_definition_versions', 'block_key'),
  ]
}

function postgresForwardSql(): readonly string[] {
  return Object.freeze([
    ...postgresDefinitionTables(),
    `CREATE TABLE IF NOT EXISTS field_value_nodes (
      node_id uuid PRIMARY KEY, entity_type text NOT NULL, entity_id text NOT NULL, group_key text NOT NULL,
      definition_revision integer NOT NULL CHECK (definition_revision > 0), field_key text NOT NULL, path text NOT NULL,
      parent_node_id uuid REFERENCES field_value_nodes(node_id) ON DELETE CASCADE, row_id text, layout_key text,
      node_kind text NOT NULL CHECK (node_kind IN ('group','repeaterRow','flexibleRow','leaf')),
      ordinal integer NOT NULL CHECK (ordinal >= 0), is_null boolean NOT NULL DEFAULT false,
      value_text text, value_number numeric, value_boolean boolean, value_date_time text, value_ref text, value_json text,
      legacy_source_ids jsonb, legacy_source_hash text, host_session_id text,
      created_at timestamptz(3) NOT NULL DEFAULT NOW(), updated_at timestamptz(3) NOT NULL DEFAULT NOW(),
      CONSTRAINT field_value_nodes_row_shape CHECK (
        (node_kind IN ('repeaterRow','flexibleRow') AND row_id IS NOT NULL)
        OR (node_kind NOT IN ('repeaterRow','flexibleRow') AND row_id IS NULL)
      ),
      CONSTRAINT field_value_nodes_layout_shape CHECK (
        (node_kind = 'flexibleRow' AND layout_key IS NOT NULL)
        OR (node_kind <> 'flexibleRow' AND layout_key IS NULL)
      ),
      CONSTRAINT field_value_nodes_lane_shape CHECK (
        CASE
          WHEN node_kind <> 'leaf' THEN is_null = false AND value_text IS NULL AND value_number IS NULL
            AND value_boolean IS NULL AND value_date_time IS NULL AND value_ref IS NULL AND value_json IS NULL
          WHEN is_null = true THEN value_text IS NULL AND value_number IS NULL AND value_boolean IS NULL
            AND value_date_time IS NULL AND value_ref IS NULL AND value_json IS NULL
          ELSE (CASE WHEN value_text IS NOT NULL THEN 1 ELSE 0 END
              + CASE WHEN value_number IS NOT NULL THEN 1 ELSE 0 END
              + CASE WHEN value_boolean IS NOT NULL THEN 1 ELSE 0 END
              + CASE WHEN value_date_time IS NOT NULL THEN 1 ELSE 0 END
              + CASE WHEN value_ref IS NOT NULL THEN 1 ELSE 0 END
              + CASE WHEN value_json IS NOT NULL THEN 1 ELSE 0 END) = 1
        END
      )
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS field_value_nodes_entity_group_path_uq
      ON field_value_nodes (entity_type, entity_id, group_key, path)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS field_value_nodes_sibling_ordinal_uq
      ON field_value_nodes (entity_type, entity_id, group_key, COALESCE(parent_node_id, '00000000-0000-0000-0000-000000000000'::uuid), ordinal)`,
    `CREATE INDEX IF NOT EXISTS field_value_nodes_entity_idx ON field_value_nodes (entity_type, entity_id, group_key)`,
    `CREATE INDEX IF NOT EXISTS field_value_nodes_definition_idx ON field_value_nodes (group_key, definition_revision)`,
    // PostgreSQL refuses a value of more than about 2,700 bytes in an index, so these two only take the start of it.
    `DROP INDEX IF EXISTS field_value_nodes_text_idx`,
    `CREATE INDEX IF NOT EXISTS field_value_nodes_text_start_idx ON field_value_nodes (entity_type, field_key, left(value_text, 200))`,
    `CREATE INDEX IF NOT EXISTS field_value_nodes_number_idx ON field_value_nodes (entity_type, field_key, value_number)`,
    `DROP INDEX IF EXISTS field_value_nodes_ref_idx`,
    `CREATE INDEX IF NOT EXISTS field_value_nodes_ref_start_idx ON field_value_nodes (entity_type, field_key, left(value_ref, 200))`,
    `CREATE TABLE IF NOT EXISTS fields_import_staging (
      host_session_id text NOT NULL, section text NOT NULL, ordinal integer NOT NULL CHECK (ordinal >= 0),
      canonical_hash text NOT NULL, payload jsonb NOT NULL, created_at timestamptz(3) NOT NULL DEFAULT NOW(),
      PRIMARY KEY (host_session_id, section, ordinal)
    )`,
    `CREATE TABLE IF NOT EXISTS fields_import_journal (
      import_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), host_session_id text NOT NULL UNIQUE,
      manifest_hash text NOT NULL, plan_hash text NOT NULL, state text NOT NULL, version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
      next_section text, next_offset integer, high_water_mark text, payload jsonb,
      created_at timestamptz(3) NOT NULL DEFAULT NOW(), updated_at timestamptz(3) NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS fields_migration_checkpoints (
      migration_id text NOT NULL, adapter text NOT NULL, phase text NOT NULL, batch_ordinal integer NOT NULL DEFAULT 0,
      version integer NOT NULL DEFAULT 0, last_key text, source_count integer NOT NULL, target_count integer,
      source_hash text NOT NULL, target_hash text, high_water_mark text,
      created_at timestamptz(3) NOT NULL DEFAULT NOW(), updated_at timestamptz(3) NOT NULL DEFAULT NOW(),
      PRIMARY KEY (migration_id, adapter, phase, batch_ordinal)
    )`,
    `CREATE TABLE IF NOT EXISTS fields_migration_write_journal (
      seq bigserial PRIMARY KEY, migration_id text NOT NULL, operation text NOT NULL, value_id text NOT NULL,
      before_value jsonb, after_value jsonb, created_at timestamptz(3) NOT NULL DEFAULT NOW()
    )`,
  ])
}

function d1ForwardSql(): readonly string[] {
  const now = "strftime('%Y-%m-%dT%H:%M:%fZ','now')"
  return Object.freeze([
    ...d1DefinitionTables(),
    `CREATE TABLE IF NOT EXISTS field_value_nodes (
      node_id TEXT PRIMARY KEY, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, group_key TEXT NOT NULL,
      definition_revision INTEGER NOT NULL CHECK (definition_revision > 0), field_key TEXT NOT NULL, path TEXT NOT NULL,
      parent_node_id TEXT REFERENCES field_value_nodes(node_id) ON DELETE CASCADE, row_id TEXT, layout_key TEXT,
      node_kind TEXT NOT NULL CHECK (node_kind IN ('group','repeaterRow','flexibleRow','leaf')),
      ordinal INTEGER NOT NULL CHECK (ordinal >= 0), is_null INTEGER NOT NULL DEFAULT 0 CHECK (is_null IN (0,1)),
      value_text TEXT, value_number TEXT, value_boolean INTEGER, value_date_time TEXT, value_ref TEXT, value_json TEXT,
      legacy_source_ids TEXT, legacy_source_hash TEXT, host_session_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      CHECK ((node_kind IN ('repeaterRow','flexibleRow') AND row_id IS NOT NULL)
        OR (node_kind NOT IN ('repeaterRow','flexibleRow') AND row_id IS NULL)),
      CHECK ((node_kind = 'flexibleRow' AND layout_key IS NOT NULL) OR (node_kind <> 'flexibleRow' AND layout_key IS NULL)),
      CHECK (CASE
        WHEN node_kind <> 'leaf' THEN is_null = 0 AND value_text IS NULL AND value_number IS NULL
          AND value_boolean IS NULL AND value_date_time IS NULL AND value_ref IS NULL AND value_json IS NULL
        WHEN is_null = 1 THEN value_text IS NULL AND value_number IS NULL AND value_boolean IS NULL
          AND value_date_time IS NULL AND value_ref IS NULL AND value_json IS NULL
        ELSE (CASE WHEN value_text IS NOT NULL THEN 1 ELSE 0 END
          + CASE WHEN value_number IS NOT NULL THEN 1 ELSE 0 END
          + CASE WHEN value_boolean IS NOT NULL THEN 1 ELSE 0 END
          + CASE WHEN value_date_time IS NOT NULL THEN 1 ELSE 0 END
          + CASE WHEN value_ref IS NOT NULL THEN 1 ELSE 0 END
          + CASE WHEN value_json IS NOT NULL THEN 1 ELSE 0 END) = 1
      END)
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS field_value_nodes_entity_group_path_uq
      ON field_value_nodes (entity_type, entity_id, group_key, path)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS field_value_nodes_sibling_ordinal_uq
      ON field_value_nodes (entity_type, entity_id, group_key, COALESCE(parent_node_id, ''), ordinal)`,
    `CREATE INDEX IF NOT EXISTS field_value_nodes_entity_idx ON field_value_nodes (entity_type, entity_id, group_key)`,
    `CREATE INDEX IF NOT EXISTS field_value_nodes_definition_idx ON field_value_nodes (group_key, definition_revision)`,
    `CREATE INDEX IF NOT EXISTS field_value_nodes_text_idx ON field_value_nodes (entity_type, field_key, value_text)`,
    `CREATE INDEX IF NOT EXISTS field_value_nodes_number_idx ON field_value_nodes (entity_type, field_key, value_number)`,
    `CREATE INDEX IF NOT EXISTS field_value_nodes_ref_idx ON field_value_nodes (entity_type, field_key, value_ref)`,
    `CREATE TABLE IF NOT EXISTS fields_import_staging (
      host_session_id TEXT NOT NULL, section TEXT NOT NULL, ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
      canonical_hash TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL,
      PRIMARY KEY (host_session_id, section, ordinal)
    )`,
    `CREATE TABLE IF NOT EXISTS fields_import_journal (
      import_id TEXT PRIMARY KEY, host_session_id TEXT NOT NULL UNIQUE, manifest_hash TEXT NOT NULL,
      plan_hash TEXT NOT NULL, state TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
      next_section TEXT, next_offset INTEGER, high_water_mark TEXT, payload TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS fields_migration_checkpoints (
      migration_id TEXT NOT NULL, adapter TEXT NOT NULL, phase TEXT NOT NULL, batch_ordinal INTEGER NOT NULL DEFAULT 0,
      version INTEGER NOT NULL DEFAULT 0, last_key TEXT, source_count INTEGER NOT NULL, target_count INTEGER,
      source_hash TEXT NOT NULL, target_hash TEXT, high_water_mark TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY (migration_id, adapter, phase, batch_ordinal)
    )`,
    `CREATE TABLE IF NOT EXISTS fields_migration_write_journal (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, migration_id TEXT NOT NULL, operation TEXT NOT NULL, value_id TEXT NOT NULL,
      before_value TEXT, after_value TEXT, created_at TEXT NOT NULL DEFAULT (${now})
    )`,
  ])
}

export function fieldsRecursiveEavForwardMigrationSql(adapter: FieldsMigrationAdapter): readonly string[] {
  return adapter === 'postgres' ? postgresForwardSql() : d1ForwardSql()
}
