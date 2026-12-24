import { sql, type SQL } from 'drizzle-orm'
import { cursorAfter, readCursor } from '@openprim/db'
import { isD1Client } from '@openprim/db/locking'
import { can, type Actor } from '@openprim/util/actor'
import { collectDefinitionVersions, STORED_BLOCK_POLICY, parseBlockDocument } from './blocks.js'
import { byBytes, bytesOf, D1_JSON_BYTES, D1_ROW_BYTES } from './d1-size.js'
import { fieldsImportSessionIsVisible, resolveFieldDefinitionVersion } from './definitions.js'
import { assertOldFieldsMoved } from './migrations/old-tables.js'
import { toEntity, type EntityRef, type RecordRef } from './model.js'
import type {
  AnyFieldDefinition,
  FieldStorageValue,
  FieldValueNodeRow,
  FieldsTransaction,
  StoredBlockDocument,
} from './schema.js'
import {
  assertFieldsAuthorized,
  fieldsRequestHash,
  FieldsLifecycleError,
  type FieldsLifecycleErrorCode,
} from './definition-lifecycle.js'
import type { FieldsDb } from './one-write.js'
import { currentGroups, restoreAround, restoreBlocksAround, withoutEmpty, type CurrentGroup } from './read-only.js'
import { changeRecord, type FieldsRecordOptions } from './record-change.js'
import { contextOf, createFieldTypeRegistry, STORED_DOCUMENT_DEPTH, type AuthorizedFieldsContext, type FieldsCallOptions, type FieldsContext } from './types.js'
import {
  decodeFieldValueNodes,
  encodeFieldValueNodes,
  redactFieldValueForRevision,
  type FieldValueMap,
} from './values.js'

export interface FieldsRevision {
  readonly id: string
  readonly ref: EntityRef
  readonly parentRevisionId: string
  readonly parentAutosaveId?: string
  readonly kind: 'revision' | 'autosave'
  readonly retentionClass?: string
  readonly definitionVersions: Readonly<Record<string, number>>
  readonly values: Readonly<Record<string, FieldStorageValue>>
  readonly blockDocument?: StoredBlockDocument
  readonly createdAt: Date
  readonly createdBy: string
  readonly sourceVersion: string
}
export interface FieldsRevisionPage {
  readonly items: readonly FieldsRevision[]
  /** For `cursor`, to get the next page. `null` at the end. */
  readonly nextCursor: string | null
}
export interface FieldsRevisionDiff {
  readonly valuePaths: readonly { path: readonly (string | number)[]; kind: 'added' | 'removed' | 'changed' }[]
  readonly blockNodes: readonly { nodeId: string; kind: 'added' | 'removed' | 'moved' | 'changed' }[]
}
export interface FieldsRevisionMutation {
  readonly expectedVersion: string
  readonly operationId: string
  readonly parentRevisionId: string
}
export interface FieldsRevisionCommand extends FieldsRevisionMutation { readonly ref: RecordRef }

const fieldsLifecycleErrorCodes: ReadonlySet<FieldsLifecycleErrorCode> = new Set<FieldsLifecycleErrorCode>([
  'validation', 'access-denied', 'not-found', 'stale-version', 'busy', 'too-large', 'operation-conflict', 'integrity',
  'capability-unavailable', 'transaction-capability', 'backup-invalid', 'corpus-drift',
])

/** Public structural error shape shared safely across separate package installs. */
export interface FieldsLifecycleErrorShape {
  readonly name: 'FieldsLifecycleError'
  readonly code: FieldsLifecycleErrorCode
  readonly detail: string
  readonly message: string
  readonly stack?: string
  readonly field?: string
}

/** Structural guard that remains valid when separate installs contribute the error. */
export function isFieldsLifecycleError(error: unknown): error is FieldsLifecycleErrorShape {
  if (typeof error !== 'object' || error === null) return false
  const candidate = error as Record<string, unknown>
  return candidate.name === 'FieldsLifecycleError'
    && typeof candidate.code === 'string'
    && fieldsLifecycleErrorCodes.has(candidate.code as FieldsLifecycleErrorCode)
    && typeof candidate.detail === 'string'
    && typeof candidate.message === 'string'
    && (candidate.stack === undefined || typeof candidate.stack === 'string')
    && (candidate.field === undefined || typeof candidate.field === 'string')
}

interface FieldsRevisionReader {
  execute<Row extends Record<string, unknown> = Record<string, unknown>>(query: Parameters<FieldsTransaction['execute']>[0]): Promise<readonly Row[] | unknown>
}

function rowsOf<Row extends Record<string, unknown>>(result: unknown): readonly Row[] {
  if (Array.isArray(result)) return result as Row[]
  if (typeof result === 'object' && result !== null) {
    const rows=(result as { rows?: unknown }).rows
    if (Array.isArray(rows)) return rows as Row[]
  }
  throw new FieldsLifecycleError('integrity', 'database adapter returned an invalid row result')
}

async function executeRows<Row extends Record<string, unknown>>(db: FieldsRevisionReader, query: Parameters<FieldsTransaction['execute']>[0]): Promise<readonly Row[]> {
  return rowsOf<Row>(await db.execute(query))
}

interface NodeRow extends Record<string, unknown> {
  nodeId: string
  entityType: string
  entityId: string
  groupKey: string
  definitionRevision: number
  fieldKey: string
  path: string
  parentNodeId: string | null
  rowId: string | null
  layoutKey: string | null
  nodeKind: FieldValueNodeRow['nodeKind']
  ordinal: number
  isNull: boolean | number
  valueText: string | null
  valueNumber: string | number | null
  valueBoolean: boolean | number | null
  valueDateTime: string | null
  valueRef: string | null
  valueJson: string | null
}
type SeenNode = { readonly nodeId: string; readonly definitionRevision: number; readonly updatedAt: unknown }
interface BlockDocumentRow extends Record<string, unknown> {
  version: number
  document: unknown
  definitionVersions: unknown
}
interface RevisionRow extends Record<string, unknown> {
  id: string
  entityType: string
  entityId: string
  parentRevisionId: string
  parentAutosaveId: string | null
  kind: 'revision' | 'autosave'
  retentionClass: string | null
  definitionVersions: unknown
  values: unknown
  blockDocument: unknown | null
  createdAt: Date | string
  createdBy: string
  sourceVersion: string
}

export function fieldsRuntimeMigrationSql(adapter: 'postgres' | 'd1'): readonly string[] {
  if (adapter === 'postgres') return Object.freeze([
    `CREATE TABLE IF NOT EXISTS field_block_documents (entity_type text NOT NULL, entity_id text NOT NULL, version integer NOT NULL DEFAULT 1 CHECK (version > 0), document jsonb NOT NULL, definition_versions jsonb NOT NULL, parent_revision_id text NOT NULL, host_session_id text, updated_by text NOT NULL, updated_at timestamptz(3) NOT NULL DEFAULT NOW(), PRIMARY KEY (entity_type, entity_id))`,
    `CREATE TABLE IF NOT EXISTS field_reusable_blocks (id text PRIMARY KEY, version integer NOT NULL DEFAULT 1 CHECK (version > 0), document jsonb NOT NULL, definition_versions jsonb NOT NULL, deleted_at timestamptz(3), host_session_id text, updated_by text NOT NULL, updated_at timestamptz(3) NOT NULL DEFAULT NOW())`,
    `CREATE TABLE IF NOT EXISTS field_revisions (id uuid PRIMARY KEY, entity_type text NOT NULL, entity_id text NOT NULL, parent_revision_id text NOT NULL, parent_autosave_id text, kind text NOT NULL CHECK (kind IN ('revision','autosave')), retention_class text, definition_versions jsonb NOT NULL, "values" jsonb NOT NULL, block_document jsonb, created_at timestamptz(3) NOT NULL DEFAULT NOW(), created_by text NOT NULL, source_version text NOT NULL, host_session_id text)`,
    `CREATE INDEX IF NOT EXISTS field_revisions_entity_created_idx ON field_revisions (entity_type, entity_id, created_at, id)`,
    `CREATE INDEX IF NOT EXISTS field_revisions_parent_idx ON field_revisions (parent_revision_id, kind)`,
    `CREATE TABLE IF NOT EXISTS fields_operation_receipts (operation_id text PRIMARY KEY, kind text NOT NULL, principal_scope text NOT NULL, request_hash text NOT NULL, result jsonb NOT NULL, created_at timestamptz(3) NOT NULL DEFAULT NOW())`,
    `CREATE INDEX IF NOT EXISTS fields_operation_receipts_kind_idx ON fields_operation_receipts (kind, created_at)`,
  ])
  return Object.freeze([
    `CREATE TABLE IF NOT EXISTS field_block_documents (entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0), document TEXT NOT NULL, definition_versions TEXT NOT NULL, parent_revision_id TEXT NOT NULL, host_session_id TEXT, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (entity_type, entity_id))`,
    `CREATE TABLE IF NOT EXISTS field_reusable_blocks (id TEXT PRIMARY KEY, version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0), document TEXT NOT NULL, definition_versions TEXT NOT NULL, deleted_at TEXT, host_session_id TEXT, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS field_revisions (id TEXT PRIMARY KEY, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, parent_revision_id TEXT NOT NULL, parent_autosave_id TEXT, kind TEXT NOT NULL CHECK (kind IN ('revision','autosave')), retention_class TEXT, definition_versions TEXT NOT NULL, "values" TEXT NOT NULL, block_document TEXT, created_at TEXT NOT NULL, created_by TEXT NOT NULL, source_version TEXT NOT NULL, host_session_id TEXT)`,
    `CREATE INDEX IF NOT EXISTS field_revisions_entity_created_idx ON field_revisions (entity_type, entity_id, created_at, id)`,
    `CREATE INDEX IF NOT EXISTS field_revisions_parent_idx ON field_revisions (parent_revision_id, kind)`,
    `CREATE TABLE IF NOT EXISTS fields_operation_receipts (operation_id TEXT PRIMARY KEY, kind TEXT NOT NULL, principal_scope TEXT NOT NULL, request_hash TEXT NOT NULL, result TEXT NOT NULL, created_at TEXT NOT NULL)`,
    `CREATE INDEX IF NOT EXISTS fields_operation_receipts_kind_idx ON fields_operation_receipts (kind, created_at)`,
  ])
}

function parseJson(value: unknown, field: string): unknown {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) as unknown }
  catch { throw new FieldsLifecycleError('integrity', `${field} contains invalid JSON`) }
}
function storage(value: unknown, depth = 0): FieldStorageValue {
  if (depth > STORED_DOCUMENT_DEPTH) throw new FieldsLifecycleError('integrity', 'snapshot exceeds maximum depth')
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new FieldsLifecycleError('integrity', 'snapshot contains a non-finite number')
    return value
  }
  if (Array.isArray(value)) return Object.freeze(value.map((item) => storage(item, depth + 1)))
  if (typeof value === 'object') {
    const out: Record<string, FieldStorageValue> = {}
    for (const key of Object.keys(value).sort()) {
      if (key === '__proto__' || key === 'prototype' || key === 'constructor') throw new FieldsLifecycleError('integrity', 'snapshot contains a forbidden key')
      const child = (value as Record<string, unknown>)[key]
      if (child !== undefined) out[key] = storage(child, depth + 1)
    }
    return Object.freeze(out)
  }
  throw new FieldsLifecycleError('integrity', `snapshot contains unsupported ${typeof value}`)
}
function record(value: unknown, field: string): Record<string, unknown> {
  const parsed = parseJson(value, field)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new FieldsLifecycleError('integrity', `${field} is malformed`)
  return parsed as Record<string, unknown>
}
function numericRecord(value: unknown, field: string): Readonly<Record<string, number>> {
  const input = record(value, field), out: Record<string, number> = {}
  for (const [key, raw] of Object.entries(input)) {
    const number = Number(raw)
    if (!Number.isSafeInteger(number) || number < 1) throw new FieldsLifecycleError('integrity', `${field}.${key} must be a positive revision`)
    out[key] = number
  }
  return Object.freeze(out)
}
function storedBlock(value: unknown): StoredBlockDocument {
  const input = record(value, 'blockDocument')
  if (input.version !== 1 || !Array.isArray(input.roots)) throw new FieldsLifecycleError('integrity', 'block document is malformed')
  return Object.freeze({ version: 1, roots: Object.freeze(input.roots.map((node) => storage(node))) })
}
function nodeFromRow(row: NodeRow): FieldValueNodeRow {
  return Object.freeze({
    nodeId: row.nodeId,
    entityType: row.entityType,
    entityId: row.entityId,
    groupKey: row.groupKey,
    definitionRevision: Number(row.definitionRevision),
    fieldKey: row.fieldKey,
    path: row.path,
    parentNodeId: row.parentNodeId,
    rowId: row.rowId,
    layoutKey: row.layoutKey,
    nodeKind: row.nodeKind,
    ordinal: Number(row.ordinal),
    isNull: row.isNull === true || row.isNull === 1,
    valueText: row.valueText,
    valueNumber: row.valueNumber === null ? null : Number(row.valueNumber),
    valueBoolean: row.valueBoolean === null ? null : row.valueBoolean === true || row.valueBoolean === 1,
    valueDateTime: row.valueDateTime,
    valueRef: row.valueRef,
    valueJson: row.valueJson,
  })
}

function recursiveRedact(
  definitions: readonly AnyFieldDefinition[],
  values: FieldValueMap,
  context: FieldsContext,
): Readonly<Record<string, FieldStorageValue>> {
  const registry = context.fieldTypeRegistry ?? createFieldTypeRegistry()
  const out: Record<string, FieldStorageValue> = {}
  for (const definition of definitions) {
    const value = values[definition.key]
    if (value === undefined) continue
    if (definition.type === 'password') {
      out[definition.key] = storage({ configured: Boolean((value as { configured?: unknown })?.configured) })
      continue
    }
    if (definition.type === 'message' || definition.type === 'accordion' || definition.type === 'tab') continue
    if (definition.type === 'group') {
      out[definition.key] = storage(recursiveRedact((definition.settings as { fields: readonly AnyFieldDefinition[] }).fields, (value ?? {}) as FieldValueMap, context))
      continue
    }
    if (definition.type === 'repeater') {
      const fields = (definition.settings as { fields: readonly AnyFieldDefinition[] }).fields
      out[definition.key] = storage((value as readonly { rowId: string; values: FieldValueMap }[]).map((row) => ({ rowId: row.rowId, values: recursiveRedact(fields, row.values, context) })))
      continue
    }
    if (definition.type === 'flexible') {
      const layouts = (definition.settings as { layouts: readonly { key: string; fields: readonly AnyFieldDefinition[] }[] }).layouts
      out[definition.key] = storage((value as readonly { rowId: string; layoutKey: string; values: FieldValueMap }[]).map((row) => {
        const layout = layouts.find((item) => item.key === row.layoutKey)
        if (!layout) throw new FieldsLifecycleError('integrity', 'snapshot references unknown flexible layout')
        return { rowId: row.rowId, layoutKey: row.layoutKey, values: recursiveRedact(layout.fields, row.values, context) }
      }))
      continue
    }
    if (definition.type === 'clone') {
      if (!context.cloneResolver) throw new FieldsLifecycleError('capability-unavailable', 'clone resolver is required to snapshot clone values')
      out[definition.key] = storage(recursiveRedact(context.cloneResolver.resolve(definition), (value ?? {}) as FieldValueMap, context))
      continue
    }
    const redacted = redactFieldValueForRevision(definition, value, registry)
    if (redacted !== 'omit') out[definition.key] = storage(redacted)
  }
  return Object.freeze(out)
}

export interface EntitySnapshot {
  /** The values as they are, by group and field. */
  readonly decoded: Readonly<Record<string, { readonly fields: readonly AnyFieldDefinition[]; readonly values: FieldValueMap }>>
  readonly version: string
  readonly definitionVersions: Readonly<Record<string, number>>
  readonly values: Readonly<Record<string, FieldStorageValue>>
  readonly blockDocument?: StoredBlockDocument
  /** Which rows were read, and when they were written. D1 looks in its batch whether they are still the same. */
  readonly guardNodes: readonly SeenNode[]
  readonly guardBlockDocument: string | null
}
export async function snapshotEntity(db: FieldsRevisionReader, ref: EntityRef, context: FieldsContext, { publishedOnly = false } = {}): Promise<EntitySnapshot> {
  const rows = await executeRows<NodeRow & SeenNode>(db, sql`
    SELECT node_id AS "nodeId", updated_at AS "updatedAt", entity_type AS "entityType", entity_id AS "entityId",
      group_key AS "groupKey", definition_revision AS "definitionRevision", field_key AS "fieldKey",
      path, parent_node_id AS "parentNodeId", row_id AS "rowId", layout_key AS "layoutKey",
      node_kind AS "nodeKind", ordinal, is_null AS "isNull", value_text AS "valueText",
      value_number AS "valueNumber", value_boolean AS "valueBoolean", value_date_time AS "valueDateTime",
      value_ref AS "valueRef", value_json AS "valueJson"
    FROM field_value_nodes
    WHERE entity_type = ${ref.entityType} AND entity_id = ${ref.entityId}
    ${publishedOnly ? sql`AND ${fieldsImportSessionIsVisible(sql`field_value_nodes.host_session_id`)}` : sql.empty()}
    ORDER BY group_key, path
  `)
  const fields = await projectFieldNodes(db, rows, context)
  return projectEntitySnapshot(fields, rows, await readEntityBlock(db, ref))
}

async function projectFieldNodes(db: FieldsRevisionReader, rows: readonly NodeRow[], context: FieldsContext) {
  const byGroup = new Map<string, NodeRow[]>()
  for (const row of rows) {
    const bucket = byGroup.get(row.groupKey) ?? []
    bucket.push(row)
    byGroup.set(row.groupKey, bucket)
  }
  const definitionVersions: Record<string, number> = {}
  const values: Record<string, FieldStorageValue> = {}
  const decodedGroups: Record<string, { fields: readonly AnyFieldDefinition[]; values: FieldValueMap }> = {}
  for (const [groupKey, bucket] of [...byGroup].sort(([left], [right]) => left.localeCompare(right))) {
    const revisions = [...new Set(bucket.map((row) => Number(row.definitionRevision)))]
    if (revisions.length !== 1) throw new FieldsLifecycleError('integrity', `current group ${groupKey} mixes immutable definition revisions`)
    const revision = revisions[0]!
    const version = await resolveFieldDefinitionVersion(db, groupKey, revision)
    const decoded = decodeFieldValueNodes(version.definition, bucket.map(nodeFromRow), {
      definitionRevision: revision,
      ...(context.cloneResolver ? { cloneResolver: { resolve: (definition) => context.cloneResolver!.resolve(definition) } } : {}),
    })
    definitionVersions[groupKey] = revision
    values[groupKey] = storage(recursiveRedact(version.definition.fields, decoded, context))
    decodedGroups[groupKey] = { fields: version.definition.fields, values: decoded }
  }
  return { definitionVersions: Object.freeze(definitionVersions), values: Object.freeze(values), decoded: Object.freeze(decodedGroups) }
}

async function readEntityBlock(db: FieldsRevisionReader, ref: EntityRef): Promise<BlockDocumentRow | undefined> {
  const rows = await executeRows<BlockDocumentRow>(db, sql`
    SELECT version, document, definition_versions AS "definitionVersions"
    FROM field_block_documents
    WHERE entity_type = ${ref.entityType} AND entity_id = ${ref.entityId}
    LIMIT 1
  `)
  return rows[0]
}

async function projectEntitySnapshot(fields: Awaited<ReturnType<typeof projectFieldNodes>>, rows: readonly SeenNode[],
  block: BlockDocumentRow | undefined): Promise<EntitySnapshot> {
  const { definitionVersions, values, decoded } = fields
  const blockDocument = block ? storedBlock(parseJson(block.document, 'blockDocument')) : undefined
  const version = await fieldsRequestHash({ definitionVersions, values, blockDocument: blockDocument ?? null })
  return Object.freeze({
    version,
    definitionVersions,
    values,
    decoded,
    ...(blockDocument ? { blockDocument } : {}),
    guardNodes: rows.map(({ nodeId, definitionRevision, updatedAt }) => ({ nodeId, definitionRevision, updatedAt })),
    guardBlockDocument: block ? (typeof block.document === 'string' ? block.document : JSON.stringify(block.document)) : null,
  })
}

/** What the snapshot becomes when these nodes take the place of the ones in the same groups. */
export async function snapshotAfter(db: FieldsRevisionReader, before: EntitySnapshot, groups: readonly string[], nodes: readonly FieldValueNodeRow[], context: FieldsContext): Promise<EntitySnapshot> {
  const written = await projectFieldNodes(db, nodes.map((node) => ({ ...node })), context)
  const others = <T>(all: Readonly<Record<string, T>>) => Object.fromEntries(Object.entries(all).filter(([key]) => !groups.includes(key)))
  return projectEntitySnapshot({
    definitionVersions: { ...others(before.definitionVersions), ...written.definitionVersions },
    values: { ...others(before.values), ...written.values },
    decoded: { ...others(before.decoded), ...written.decoded },
  }, [], before.blockDocument ? { version: 1, document: before.blockDocument, definitionVersions: {} } : undefined)
}

/**
 * True as long as the values and the block document of a record are the ones in the snapshot. For D1.
 * Whoever writes a value makes a new row or sets `updated_at`, so this also sees a change of a text that is too long to send along.
 */
export function snapshotStillHolds(ref: EntityRef, { guardNodes, guardBlockDocument }: EntitySnapshot): SQL {
  const ofRecord = sql`entity_type = ${ref.entityType} AND entity_id = ${ref.entityId}`
  const seen = JSON.stringify(guardNodes.map(({ nodeId, definitionRevision, updatedAt }) => [nodeId, Number(definitionRevision), updatedAt]))
  return sql`(SELECT COUNT(*) FROM field_value_nodes WHERE ${ofRecord}) = ${guardNodes.length}
    AND NOT EXISTS (SELECT node_id, definition_revision, updated_at FROM field_value_nodes WHERE ${ofRecord}
      EXCEPT SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]') FROM json_each(${seen}))
    AND ${guardBlockDocument === null ? sql`NOT EXISTS (SELECT 1 FROM field_block_documents WHERE ${ofRecord})`
      : sql`EXISTS (SELECT 1 FROM field_block_documents WHERE ${ofRecord} AND document = ${guardBlockDocument})`}`
}

const captureRequestHash = (ref: EntityRef, { expectedVersion, parentRevisionId }: FieldsRevisionMutation) =>
  fieldsRequestHash({ ref, kind: 'revision', expectedVersion, parentRevisionId, parentAutosaveId: null, retentionClass: null })

function revisionFromRow(row: RevisionRow): FieldsRevision {
  const definitionVersions = numericRecord(row.definitionVersions, 'definitionVersions')
  const valuesObject = record(row.values, 'values')
  const values: Record<string, FieldStorageValue> = {}
  for (const [key, value] of Object.entries(valuesObject)) values[key] = storage(value)
  const blockDocument = row.blockDocument === null ? undefined : storedBlock(parseJson(row.blockDocument, 'blockDocument'))
  return Object.freeze({
    id: row.id,
    ref: Object.freeze({ entityType: row.entityType, entityId: row.entityId }),
    parentRevisionId: row.parentRevisionId,
    ...(row.parentAutosaveId ? { parentAutosaveId: row.parentAutosaveId } : {}),
    kind: row.kind,
    ...(row.retentionClass ? { retentionClass: row.retentionClass } : {}),
    definitionVersions,
    values: Object.freeze(values),
    ...(blockDocument ? { blockDocument } : {}),
    createdAt: row.createdAt instanceof Date ? new Date(row.createdAt) : new Date(row.createdAt),
    createdBy: row.createdBy,
    sourceVersion: row.sourceVersion,
  })
}

async function requireRevision(db: FieldsRevisionReader, ref: EntityRef, id: string): Promise<FieldsRevision> {
  const rows = await executeRows<RevisionRow>(db, sql`
    SELECT id, entity_type AS "entityType", entity_id AS "entityId",
      parent_revision_id AS "parentRevisionId", parent_autosave_id AS "parentAutosaveId",
      kind, retention_class AS "retentionClass", definition_versions AS "definitionVersions",
      "values" AS "values", block_document AS "blockDocument", created_at AS "createdAt",
      created_by AS "createdBy", source_version AS "sourceVersion"
    FROM field_revisions
    WHERE id = ${id} AND entity_type = ${ref.entityType} AND entity_id = ${ref.entityId}
    LIMIT 1
  `)
  const row = rows[0]
  if (!row) throw new FieldsLifecycleError('not-found', 'revision is unavailable')
  return revisionFromRow(row)
}

function insertRevisionStatement(revision: FieldsRevision): SQL {
  return sql`
    INSERT INTO field_revisions (
      id, entity_type, entity_id, parent_revision_id, parent_autosave_id, kind,
      retention_class, definition_versions, "values", block_document,
      created_at, created_by, source_version
    ) VALUES (
      ${revision.id}, ${revision.ref.entityType}, ${revision.ref.entityId}, ${revision.parentRevisionId},
      ${revision.parentAutosaveId ?? null}, ${revision.kind}, ${revision.retentionClass ?? null},
      ${JSON.stringify(revision.definitionVersions)}, ${JSON.stringify(revision.values)},
      ${revision.blockDocument ? JSON.stringify(revision.blockDocument) : null},
      ${revision.createdAt.toISOString()}, ${revision.createdBy}, ${revision.sourceVersion}
    )
  `
}

function buildRevision(ref: EntityRef, parentRevisionId: string, snapshot: EntitySnapshot, createdBy: string): FieldsRevision {
  return Object.freeze({
    id: crypto.randomUUID(),
    ref: Object.freeze({ ...ref }),
    parentRevisionId,
    kind: 'revision',
    definitionVersions: snapshot.definitionVersions,
    values: snapshot.values,
    ...(snapshot.blockDocument ? { blockDocument: snapshot.blockDocument } : {}),
    createdAt: new Date(),
    createdBy,
    sourceVersion: snapshot.version,
  })
}

function assertParentRevision(parentRevisionId: string): void {
  if (!parentRevisionId || parentRevisionId.length > 256) throw new FieldsLifecycleError('validation', 'parentRevisionId is required', 'parentRevisionId')
}

async function readExpectedSnapshot(db: FieldsRevisionReader, ref: EntityRef, expectedVersion: string, context: FieldsContext): Promise<EntitySnapshot> {
  const current = await snapshotEntity(db, ref, context)
  if (current.version !== expectedVersion) throw new FieldsLifecycleError('stale-version', 'current fields version changed')
  return current
}

/**
 * Keeps the values and blocks of a record as a version that never changes. `expectedVersion` is the `version` that `getValues`
 * gave, and `parentRevisionId` is your own version of the record that it belongs to.
 */
export async function captureFieldsRevision(db: FieldsDb, actor: Actor, input: FieldsRevisionCommand, options: FieldsRecordOptions): Promise<FieldsRevision> {
  const entity = toEntity(input.ref), d1 = isD1Client(db)
  assertParentRevision(input.parentRevisionId)
  return changeRecord(db, actor, options, {
    entity, action: 'revision.saved', operationId: input.operationId, kind: 'fields:revision', requestHash: await captureRequestHash(entity, input),
    again: (reader, saved) => requireRevision(reader, entity, String(saved.id)),
    async plan(reader, context) {
      await assertOldFieldsMoved(reader, db, d1)
      const current = await readExpectedSnapshot(reader, entity, input.expectedVersion, context)
      const revision = buildRevision(entity, input.parentRevisionId, current, context.actor.userId)
      if (d1) assertFitsRow(revision)
      return { checks: d1 ? [snapshotStillHolds(entity, current)] : [], writes: [insertRevisionStatement(revision)], saved: { id: revision.id }, result: revision }
    },
  })
}
export async function getFieldsRevision(db: FieldsDb, actor: Actor, { ref, revisionId }: { ref: RecordRef; revisionId: string }, options: FieldsCallOptions): Promise<FieldsRevision | null> {
  const entity = toEntity(ref)
  await assertFieldsAuthorized(contextOf(actor, options), 'read', entity)
  try { return await requireRevision(db, entity, revisionId) }
  catch (error) {
    if (error instanceof FieldsLifecycleError && error.code === 'not-found') return null
    throw error
  }
}
export async function listFieldsRevisions(
  db: FieldsDb,
  actor: Actor,
  input: {
    ref: RecordRef
    /** The `nextCursor` of the page before. */
    cursor?: string | null
    limit: number
    kind?: 'revision' | 'autosave'
    /** Only what was kept for this version of yours. */
    parentRevisionId?: string
  },
  options: FieldsCallOptions,
): Promise<FieldsRevisionPage> {
  const ref = toEntity(input.ref)
  await assertFieldsAuthorized(contextOf(actor, options), 'read', ref)
  const limit = Math.min(Math.max(Number.isSafeInteger(input.limit) ? input.limit : 20, 1), 100)
  const before = input.cursor == null ? null : readCursor(input.cursor)
  if (input.cursor != null && !before) throw new FieldsLifecycleError('validation', 'cursor is invalid', 'cursor')
  const kindClause = input.kind ? sql`AND kind = ${input.kind}` : sql``
  const parentClause = input.parentRevisionId === undefined ? sql`` : sql`AND parent_revision_id = ${input.parentRevisionId}`
  const cursorClause = before
    ? sql`AND (created_at < ${before.createdAt.toISOString()} OR (created_at = ${before.createdAt.toISOString()} AND id < ${before.id}))`
    : sql``
  const rows = await executeRows<RevisionRow>(db, sql`
    SELECT id, entity_type AS "entityType", entity_id AS "entityId",
      parent_revision_id AS "parentRevisionId", parent_autosave_id AS "parentAutosaveId",
      kind, retention_class AS "retentionClass", definition_versions AS "definitionVersions",
      "values" AS "values", block_document AS "blockDocument", created_at AS "createdAt",
      created_by AS "createdBy", source_version AS "sourceVersion"
    FROM field_revisions
    WHERE entity_type = ${ref.entityType} AND entity_id = ${ref.entityId}
      ${kindClause} ${parentClause} ${cursorClause}
    ORDER BY created_at DESC, id DESC
    LIMIT ${limit + 1}
  `)
  const items = rows.slice(0, limit).map(revisionFromRow)
  const last = items.at(-1)
  return Object.freeze({
    items: Object.freeze(items),
    nextCursor: rows.length > limit && last ? cursorAfter(last) : null,
  })
}

function flatten(value: unknown, path: (string | number)[] = [], out = new Map<string, string>()): Map<string, string> {
  if (value === null || typeof value !== 'object') { out.set(JSON.stringify(path), JSON.stringify(value)); return out }
  if (Array.isArray(value)) { value.forEach((item, index) => flatten(item, [...path, index], out)); return out }
  for (const key of Object.keys(value as Record<string, unknown>).sort()) flatten((value as Record<string, unknown>)[key], [...path, key], out)
  return out
}
function blockNodeState(document: StoredBlockDocument | undefined): Map<string, { path: string; hash: string }> {
  const out = new Map<string, { path: string; hash: string }>()
  const walk = (node: unknown, path: string) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return
    const value = node as Record<string, unknown>
    if (typeof value.id === 'string') out.set(value.id, { path, hash: JSON.stringify(storage(value)) })
    if (Array.isArray(value.children)) value.children.forEach((child, index) => walk(child, `${path}/${index}`))
  }
  document?.roots.forEach((node, index) => walk(node, String(index)))
  return out
}
export async function diffFieldsRevisions(
  db: FieldsDb, actor: Actor, input: { ref: RecordRef; leftRevisionId: string; rightRevisionId: string }, options: FieldsCallOptions,
): Promise<FieldsRevisionDiff> {
  const ref = toEntity(input.ref), { leftRevisionId, rightRevisionId } = input
  await assertFieldsAuthorized(contextOf(actor, options), 'read', ref)
  const [left, right] = await Promise.all([requireRevision(db, ref, leftRevisionId), requireRevision(db, ref, rightRevisionId)])
  const before = flatten(left.values), after = flatten(right.values)
  const valuePaths: { path: (string | number)[]; kind: 'added' | 'removed' | 'changed' }[] = []
  for (const key of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const leftValue = before.get(key), rightValue = after.get(key)
    if (leftValue === rightValue) continue
    valuePaths.push({ path: JSON.parse(key) as (string | number)[], kind: leftValue === undefined ? 'added' : rightValue === undefined ? 'removed' : 'changed' })
  }
  const leftBlocks = blockNodeState(left.blockDocument), rightBlocks = blockNodeState(right.blockDocument)
  const blockNodes: { nodeId: string; kind: 'added' | 'removed' | 'moved' | 'changed' }[] = []
  for (const id of [...new Set([...leftBlocks.keys(), ...rightBlocks.keys()])].sort()) {
    const leftNode = leftBlocks.get(id), rightNode = rightBlocks.get(id)
    if (!leftNode) blockNodes.push({ nodeId: id, kind: 'added' })
    else if (!rightNode) blockNodes.push({ nodeId: id, kind: 'removed' })
    else if (leftNode.path !== rightNode.path) blockNodes.push({ nodeId: id, kind: 'moved' })
    else if (leftNode.hash !== rightNode.hash) blockNodes.push({ nodeId: id, kind: 'changed' })
  }
  return Object.freeze({ valuePaths: Object.freeze(valuePaths), blockNodes: Object.freeze(blockNodes) })
}

function preservePasswordValues(
  definitions: readonly AnyFieldDefinition[],
  revision: Record<string, unknown>,
  current: Record<string, unknown>,
  context: FieldsContext,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...revision }
  for (const definition of definitions) {
    if (definition.type === 'password') {
      if (Object.prototype.hasOwnProperty.call(current, definition.key)) out[definition.key] = current[definition.key]
      else delete out[definition.key]
      continue
    }
    const revisionValue = revision[definition.key], currentValue = current[definition.key]
    if (definition.type === 'group' && revisionValue && typeof revisionValue === 'object' && !Array.isArray(revisionValue)) {
      out[definition.key] = preservePasswordValues((definition.settings as { fields: readonly AnyFieldDefinition[] }).fields, revisionValue as Record<string, unknown>, (currentValue ?? {}) as Record<string, unknown>, context)
      continue
    }
    if (definition.type === 'repeater' && Array.isArray(revisionValue)) {
      const fields = (definition.settings as { fields: readonly AnyFieldDefinition[] }).fields
      const currentRows = Array.isArray(currentValue) ? currentValue as Array<{ rowId?: string; values?: Record<string, unknown> }> : []
      out[definition.key] = revisionValue.map((raw) => {
        const row = raw as { rowId: string; values: Record<string, unknown> }
        const currentRow = currentRows.find((candidate) => candidate.rowId === row.rowId)
        return { ...row, values: preservePasswordValues(fields, row.values, currentRow?.values ?? {}, context) }
      })
      continue
    }
    if (definition.type === 'flexible' && Array.isArray(revisionValue)) {
      const layouts = (definition.settings as { layouts: readonly { key: string; fields: readonly AnyFieldDefinition[] }[] }).layouts
      const currentRows = Array.isArray(currentValue) ? currentValue as Array<{ rowId?: string; values?: Record<string, unknown> }> : []
      out[definition.key] = revisionValue.map((raw) => {
        const row = raw as { rowId: string; layoutKey: string; values: Record<string, unknown> }
        const layout = layouts.find((candidate) => candidate.key === row.layoutKey)
        if (!layout) throw new FieldsLifecycleError('integrity', 'revision references unknown flexible layout')
        const currentRow = currentRows.find((candidate) => candidate.rowId === row.rowId)
        return { ...row, values: preservePasswordValues(layout.fields, row.values, currentRow?.values ?? {}, context) }
      })
      continue
    }
    if (definition.type === 'clone' && revisionValue && typeof revisionValue === 'object' && !Array.isArray(revisionValue)) {
      if (!context.cloneResolver) throw new FieldsLifecycleError('capability-unavailable', 'clone resolver is required to restore clone values')
      out[definition.key] = preservePasswordValues(context.cloneResolver.resolve(definition), revisionValue as Record<string, unknown>, (currentValue ?? {}) as Record<string, unknown>, context)
    }
  }
  return out
}

export function insertNode(row: FieldValueNodeRow): SQL {
  return sql`INSERT INTO field_value_nodes (
        node_id, entity_type, entity_id, group_key, definition_revision, field_key, path,
        parent_node_id, row_id, layout_key, node_kind, ordinal, is_null,
        value_text, value_number, value_boolean, value_date_time, value_ref, value_json,
        created_at, updated_at
      ) VALUES (
        ${row.nodeId}, ${row.entityType}, ${row.entityId}, ${row.groupKey}, ${row.definitionRevision},
        ${row.fieldKey}, ${row.path}, ${row.parentNodeId}, ${row.rowId}, ${row.layoutKey}, ${row.nodeKind},
        ${row.ordinal}, ${row.isNull}, ${row.valueText}, ${row.valueNumber}, ${row.valueBoolean},
        ${row.valueDateTime}, ${row.valueRef}, ${row.valueJson}, ${new Date().toISOString()}, ${new Date().toISOString()}
      )`
}

function blockSnapshotStatement(
  ref: EntityRef,
  document: StoredBlockDocument,
  definitionVersions: Readonly<Record<string, number>>,
  parentRevisionId: string,
  principalId: string,
  version: number,
): SQL {
  return sql`
    INSERT INTO field_block_documents (
      entity_type, entity_id, version, document, definition_versions,
      parent_revision_id, updated_by, updated_at
    ) VALUES (
      ${ref.entityType}, ${ref.entityId}, ${version}, ${JSON.stringify(document)},
      ${JSON.stringify(definitionVersions)}, ${parentRevisionId}, ${principalId}, ${new Date().toISOString()}
    )
    ON CONFLICT (entity_type, entity_id) DO UPDATE SET
      version = EXCLUDED.version,
      document = EXCLUDED.document,
      definition_versions = EXCLUDED.definition_versions,
      parent_revision_id = EXCLUDED.parent_revision_id,
      updated_by = EXCLUDED.updated_by,
      updated_at = EXCLUDED.updated_at
  `
}

function deleteBlockSnapshot(ref: EntityRef): SQL {
  return sql`DELETE FROM field_block_documents WHERE entity_type = ${ref.entityType} AND entity_id = ${ref.entityId}`
}

const parsedBlocks = (document: StoredBlockDocument) => parseBlockDocument(JSON.stringify(document), STORED_BLOCK_POLICY)

async function restoreValueNodes(db: FieldsRevisionReader, ref: EntityRef, source: FieldsRevision,
  current: EntitySnapshot, context: AuthorizedFieldsContext, mayEditReadOnly: boolean): Promise<{ nodes: FieldValueNodeRow[]; kept: string[] }> {
  const nodes: FieldValueNodeRow[] = [], kept: string[] = []
  // What the version does not have goes away, except for read-only fields.
  const revisions = mayEditReadOnly ? source.definitionVersions : { ...current.definitionVersions, ...source.definitionVersions }
  const today = mayEditReadOnly ? new Map<string, CurrentGroup>() : await currentGroups(db, Object.keys(revisions))
  for (const [groupKey, definitionRevision] of Object.entries(revisions).sort(([left], [right]) => left.localeCompare(right))) {
    let { definition } = await resolveFieldDefinitionVersion(db, groupKey, definitionRevision), revision = definitionRevision
    const revisionValues = record(source.values[groupKey] ?? {}, `revision.values.${groupKey}`)
    const currentValues = record(current.values[groupKey] ?? {}, `current.values.${groupKey}`), wasThere = Object.hasOwn(source.definitionVersions, groupKey)
    let restoredValues: FieldValueMap = wasThere ? preservePasswordValues(definition.fields, revisionValues, currentValues, context) : {}
    if (!mayEditReadOnly) {
      const now = current.decoded[groupKey] ?? { fields: [], values: {} }
      const restored = await restoreAround({ fields: definition.fields, values: restoredValues }, now, today.get(groupKey)?.definition.fields, groupKey, context)
      restoredValues = restored.values
      kept.push(...restored.kept)
      if (restored.inUse) {
        revision = current.definitionVersions[groupKey]!
        definition = (await resolveFieldDefinitionVersion(db, groupKey, revision)).definition
        restoredValues = preservePasswordValues(definition.fields, restoredValues, currentValues, context)
      }
      if (!wasThere && Object.keys(withoutEmpty(definition.fields, restoredValues, context.cloneResolver)).length === 0) continue
    }
    const ids = new Map<string, string>()
    const nodeIdForPath = (path: string) => {
      let id = ids.get(path)
      if (!id) { id = crypto.randomUUID(); ids.set(path, id) }
      return id
    }
    nodes.push(...encodeFieldValueNodes(definition, restoredValues, {
      entityType: ref.entityType, entityId: ref.entityId, definitionRevision: revision, nodeIdForPath,
      ...(context.cloneResolver ? { cloneResolver: { resolve: (field) => context.cloneResolver!.resolve(field) } } : {}),
    }))
  }
  return { nodes, kept }
}

/** The writes that make a record what it was in `source`, and the version that comes out of it. */
async function planRestore(db: FieldsRevisionReader, ref: EntityRef, source: FieldsRevision, current: EntitySnapshot,
  parentRevisionId: string, context: AuthorizedFieldsContext, d1: boolean) {
  const bytes = (value: unknown) => d1 ? boundedRestoreValue(value) : JSON.stringify(value), { userId } = context.actor
  const mayEditReadOnly = can(context.actor, 'fields.editReadOnly')
  const { nodes, kept } = await restoreValueNodes(db, ref, source, current, context, mayEditReadOnly)
  let { blockDocument } = source
  if (blockDocument && !mayEditReadOnly) {
    const restored = await restoreBlocksAround(db, parsedBlocks(blockDocument), current.blockDocument && parsedBlocks(current.blockDocument), context)
    // Without anything kept, the document stays exactly what it was.
    if (restored.kept.length > 0) blockDocument = storedBlock(JSON.stringify(restored.document))
    kept.push(...restored.kept)
  }
  const block = blockDocument ? {
    version: Number((await readEntityBlock(db, ref))?.version ?? 0) + 1,
    document: bytes(blockDocument), definitionVersions: collectDefinitionVersions(parsedBlocks(blockDocument)),
  } : undefined
  const snapshot = await projectEntitySnapshot(await projectFieldNodes(db, nodes.map(node => ({ ...node })), context), [], block)
  const revision = buildRevision(ref, parentRevisionId, snapshot, userId)
  if (d1) assertFitsRow(revision)
  const writes = [sql`DELETE FROM field_value_nodes WHERE entity_type = ${ref.entityType} AND entity_id = ${ref.entityId}`]
  if (nodes.length) writes.push(...(d1 ? insertNodesOnD1(nodes) : nodes.map(insertNode)))
  if (blockDocument && block) writes.push(blockSnapshotStatement(ref, blockDocument, block.definitionVersions, parentRevisionId, userId, block.version))
  else if (current.blockDocument) writes.push(deleteBlockSnapshot(ref))
  writes.push(insertRevisionStatement(revision))
  return { version: snapshot.version, revision, kept, writes }
}

/**
 * Makes the values and blocks of a record what they were in a version, and keeps the result as a new version. Without the right
 * `fields.editReadOnly`, each read-only field keeps the value that it has now, also in blocks and rows that are still there. In a block or
 * row that comes back, it gets its default, or nothing. `kept` names the ones that differ from the version, for example `sale.price` or
 * `roots.0.fieldGroups.sale.price`.
 *
 * When the definition of that version has no place for these values, the others come back in the definition that the record uses now, as far as
 * they fit. `kept` names those that do not fit, too.
 */
export async function restoreFieldsRevision(
  db: FieldsDb, actor: Actor, input: FieldsRevisionCommand & { readonly revisionId: string }, options: FieldsRecordOptions,
): Promise<{ version: string; revision: FieldsRevision; kept: readonly string[] }> {
  const entity = toEntity(input.ref), { revisionId, expectedVersion, parentRevisionId } = input, d1 = isD1Client(db)
  assertParentRevision(parentRevisionId)
  return changeRecord(db, actor, options, {
    entity, action: 'revision.restored', operationId: input.operationId, kind: 'fields:restore-revision',
    requestHash: await fieldsRequestHash({ ref: entity, revisionId, expectedVersion, parentRevisionId }),
    again: async (reader, saved) => ({ version: String(saved.version), revision: await requireRevision(reader, entity, String(saved.revisionId)), kept: (saved.kept ?? []) as readonly string[] }),
    async plan(reader, context) {
      await assertOldFieldsMoved(reader, db, d1)
      const source = await requireRevision(reader, entity, revisionId)
      const current = await readExpectedSnapshot(reader, entity, expectedVersion, context)
      const { version, revision, kept, writes } = await planRestore(reader, entity, source, current, parentRevisionId, context, d1)
      return { checks: d1 ? [snapshotStillHolds(entity, current)] : [], writes, saved: { version, revisionId: revision.id, kept }, result: { version, revision, kept } }
    },
  })
}

function boundedRestoreValue(value: unknown): string {
  if (bytesOf(value) > D1_ROW_BYTES) throw new FieldsLifecycleError('too-large', 'revision restore exceeds the D1 bound-value limit', 'd1BoundValueBytes')
  return JSON.stringify(value)
}

/** A version of a record is one row. */
function assertFitsRow({ definitionVersions, values, blockDocument }: FieldsRevision): void {
  if (bytesOf([definitionVersions, values, blockDocument ?? null]) > D1_ROW_BYTES) throw new FieldsLifecycleError('too-large', 'the record is too large for D1 to keep as a version. setValues makes it shorter without one', 'd1BoundValueBytes')
}

/** The rows in as few statements as D1 allows. One that is too long for the others goes by itself. */
export function insertNodesOnD1(nodes: readonly FieldValueNodeRow[]): SQL[] {
  return byBytes(nodes, D1_JSON_BYTES).map((part) => {
    const [node] = part
    if (part.length > 1 || bytesOf(node) <= D1_JSON_BYTES) return insertNodesAsJson(part)
    if (bytesOf(node!.valueText ?? node!.valueJson) > D1_ROW_BYTES) throw new FieldsLifecycleError('too-large', 'a value is too large for D1', 'd1BoundValueBytes')
    return insertNode(node!)
  })
}

function insertNodesAsJson(nodes: readonly FieldValueNodeRow[]): SQL {
  const now = new Date().toISOString()
  return sql`INSERT INTO field_value_nodes (node_id, entity_type, entity_id, group_key, definition_revision,
    field_key, path, parent_node_id, row_id, layout_key, node_kind, ordinal, is_null, value_text, value_number,
    value_boolean, value_date_time, value_ref, value_json, created_at, updated_at)
    SELECT json_extract(value, '$.nodeId'), json_extract(value, '$.entityType'), json_extract(value, '$.entityId'),
      json_extract(value, '$.groupKey'), json_extract(value, '$.definitionRevision'), json_extract(value, '$.fieldKey'),
      json_extract(value, '$.path'), json_extract(value, '$.parentNodeId'), json_extract(value, '$.rowId'),
      json_extract(value, '$.layoutKey'), json_extract(value, '$.nodeKind'), json_extract(value, '$.ordinal'),
      json_extract(value, '$.isNull'), json_extract(value, '$.valueText'), json_extract(value, '$.valueNumber'),
      json_extract(value, '$.valueBoolean'), json_extract(value, '$.valueDateTime'), json_extract(value, '$.valueRef'),
      json_extract(value, '$.valueJson'), ${now}, ${now} FROM json_each(${JSON.stringify(
        // SQLite would shorten a number with many digits, so it goes as text.
        nodes.map((node) => node.valueNumber === null ? node : { ...node, valueNumber: String(node.valueNumber) }),
      )})`
}
