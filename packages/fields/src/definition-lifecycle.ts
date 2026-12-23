import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core'
import { d1AssertPreviousChanges, type D1BatchItem, type D1Client, type D1PreparedContribution } from '@openprim/db/sqlite/d1'
import { getTransactionIdentity, isTransactionCapabilityError, type TransactionIdentity } from '@openprim/db'
import { canonicalFieldsMigrationHash } from './migrations/recursive-eav.js'
import { fieldsImportSessionIsVisible, resolveFieldDefinitionVersion } from './definitions.js'
import { isFieldValidationError } from './errors.js'
import { decodeFieldValueNodes, encodeFieldValueNodes, type FieldValueMap } from './values.js'
import type { EntityRef } from './model.js'
import { canonicalFieldGroupHash, isFieldDefinitionVersionError, parseFieldGroupDefinition, type AnyFieldDefinition, type FieldGroup, type FieldPath, type FieldStorageValue, type FieldValueNodeRow, type FieldsTransaction } from './schema.js'
import { requireAuthorizedFieldsContext, type AuthorizedFieldsContext, type FieldsAction, type FieldsContext } from './types.js'
import type { CodeOptionsPage, OptionsPageDeactivateStrategy, OptionsPageImpact } from './options.js'
import type { CodeFieldBlock, FieldBlockChangeStrategy, FieldBlockDefinitionImpact } from './blocks.js'

export type FieldsLifecycleErrorCode =
  | 'validation'
  | 'access-denied'
  | 'not-found'
  | 'stale-version'
  | 'operation-conflict'
  | 'integrity'
  | 'capability-unavailable'
  | 'transaction-capability'
  | 'backup-invalid'
  | 'corpus-drift'

export class FieldsLifecycleError extends Error {
  override readonly name = 'FieldsLifecycleError'
  constructor(readonly code: FieldsLifecycleErrorCode, readonly detail: string, readonly field?: string) {
    super(`fields lifecycle ${code}: ${detail}${field ? ` (${field})` : ''}`)
  }
}

export interface FieldsDefinitionEvent {
  readonly id: string
  readonly version: 1
  readonly kind: 'codeRegistryReconciled'
  readonly operationId: string
  readonly principalId: string
  readonly fromVersion: string
  readonly toVersion: string
  readonly changedKeys: readonly string[]
  readonly strategiesHash: string
  readonly corpusHashes: readonly string[]
  readonly affectedCounts: Readonly<Record<string, number>>
}
export interface FieldsDefinitionEffects {
  audit(tx: FieldsTransaction, event: FieldsDefinitionEvent): Promise<void>
  enqueue(tx: FieldsTransaction, event: FieldsDefinitionEvent): Promise<void>
}

export interface FieldsBackupManifest {
  readonly id: string
  readonly scopeHash: string
  readonly corpusVersion: string
  readonly corpusHash: string
  readonly itemCounts: Readonly<Record<string, number>>
  readonly byteCount: number
  readonly immutable: true
}
export interface FieldsBackupSnapshot {
  readonly manifest: FieldsBackupManifest
  readonly payload: FieldStorageValue
}
export interface FieldsBackupStore {
  verify(
    tx: FieldsTransaction,
    backupId: string,
    scopeHash: string,
    corpusVersion: string,
    corpusHash: string,
    expectedCounts: Readonly<Record<string, number>>,
  ): Promise<FieldsBackupManifest>
  read(tx: FieldsTransaction, manifest: FieldsBackupManifest): Promise<FieldsBackupSnapshot>
}
export interface FieldsDestructiveEvent {
  readonly operationId: string
  readonly principalId: string
  readonly definitionKind: 'group' | 'optionsPage' | 'block'
  readonly definitionKey: string
  readonly strategy: FieldStorageValue
  readonly authorizationPolicyVersion: string
  readonly corpusVersion: string
  readonly corpusHash: string
  readonly previewToken: string
  readonly affectedCounts: Readonly<Record<string, number>>
  readonly backup: FieldsBackupManifest
}
export interface FieldsBackupRestoreEvent {
  readonly kind: 'backupRestored'
  readonly operationId: string
  readonly principalId: string
  readonly authorizationPolicyVersion: string
  readonly manifest: FieldsBackupManifest
  readonly destinationCorpusHash: string
  readonly restoredCounts: Readonly<Record<string, number>>
}
export type FieldsDestructiveEffectEvent = FieldsDestructiveEvent | FieldsBackupRestoreEvent
export interface FieldsDestructiveEffects {
  readonly audit: { record(tx: FieldsTransaction, event: FieldsDestructiveEffectEvent): Promise<void> }
  readonly outbox: { enqueue(tx: FieldsTransaction, event: FieldsDestructiveEffectEvent): Promise<void> }
}
export interface FieldsDestructiveDependencies {
  readonly backups: FieldsBackupStore
  readonly effects: FieldsDestructiveEffects
}
export interface FieldsBackupRestoreResult {
  readonly operationId: string
  readonly manifestId: string
  readonly destinationCorpusHash: string
  readonly restoredCounts: Readonly<Record<string, number>>
}

interface ReceiptRow extends Record<string, unknown> {
  kind: string
  principalScope: string
  requestHash: string
  result: unknown
}
export interface FieldsOperationReceipt<T extends FieldStorageValue = FieldStorageValue> {
  readonly kind: string
  readonly principalScope: string
  readonly requestHash: string
  readonly result: T
}

function freezeStorage(value: unknown, field = 'result', depth = 0): FieldStorageValue {
  if (depth > 20) throw new FieldsLifecycleError('integrity', 'stored payload exceeds maximum depth', field)
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new FieldsLifecycleError('integrity', 'stored payload contains a non-finite number', field)
    return value
  }
  if (Array.isArray(value)) return Object.freeze(value.map((item, index) => freezeStorage(item, `${field}.${index}`, depth + 1)))
  if (typeof value === 'object') {
    const output: Record<string, FieldStorageValue> = {}
    for (const key of Object.keys(value).sort()) {
      if (key === '__proto__' || key === 'prototype' || key === 'constructor') throw new FieldsLifecycleError('integrity', 'stored payload contains a forbidden key', `${field}.${key}`)
      const child = (value as Record<string, unknown>)[key]
      if (child !== undefined) output[key] = freezeStorage(child, `${field}.${key}`, depth + 1)
    }
    return Object.freeze(output)
  }
  throw new FieldsLifecycleError('integrity', `stored payload contains unsupported ${typeof value}`, field)
}

export function assertActiveFieldsTransaction(tx: FieldsTransaction, expectedIdentity?: TransactionIdentity): TransactionIdentity {
  try {
    const identity = getTransactionIdentity(tx)
    if (expectedIdentity !== undefined && identity !== expectedIdentity) throw new FieldsLifecycleError('transaction-capability', 'transaction identity does not match the parent composite')
    return identity
  } catch (error) {
    if (error instanceof FieldsLifecycleError) throw error
    if (isTransactionCapabilityError(error)) throw new FieldsLifecycleError('transaction-capability', error.reason)
    throw error
  }
}

export function authorizedFieldsContext(context: FieldsContext): AuthorizedFieldsContext {
  try { return requireAuthorizedFieldsContext(context) }
  catch { throw new FieldsLifecycleError('access-denied', 'fields operation is unavailable') }
}
export async function assertFieldsAuthorized(context: FieldsContext, action: FieldsAction, ref: EntityRef): Promise<AuthorizedFieldsContext> {
  const authorized = authorizedFieldsContext(context)
  try { await authorized.authorization.assert(authorized.principal, action, ref) }
  catch { throw new FieldsLifecycleError('access-denied', 'fields operation is unavailable') }
  return authorized
}
export function assertPrincipalCapability(context: AuthorizedFieldsContext, capability: string): void {
  if (!context.principal.capabilities.has(capability)) throw new FieldsLifecycleError('access-denied', 'fields operation is unavailable')
}
export async function assertDefinitionMigration(context: FieldsContext, entityTypes: readonly string[]): Promise<{ context: AuthorizedFieldsContext; policyVersion: string }> {
  const authorized = authorizedFieldsContext(context)
  try {
    await authorized.authorization.assert(authorized.principal, 'manageDefinitions', { entityType: 'fields-definition', entityId: '*' })
    const result = await authorized.authorization.assertDefinitionMigration(authorized.principal, Object.freeze([...new Set(entityTypes)].sort()))
    if (!result || typeof result.policyVersion !== 'string' || result.policyVersion.length === 0) throw new Error('invalid policy version')
    return { context: authorized, policyVersion: result.policyVersion }
  } catch {
    throw new FieldsLifecycleError('access-denied', 'fields operation is unavailable')
  }
}

export function principalScope(context: AuthorizedFieldsContext): string {
  return `${context.principal.system === true ? 'system' : 'principal'}:${context.principal.id}`
}
export async function fieldsRequestHash(value: unknown): Promise<string> { return canonicalFieldsMigrationHash(value) }

export async function readFieldsReceipt<T extends FieldStorageValue = FieldStorageValue>(db: FieldsLifecycleReader, operationId: string): Promise<FieldsOperationReceipt<T> | null> {
  const rows = lifecycleRows<ReceiptRow>(await db.execute(sql`SELECT kind, principal_scope AS "principalScope", request_hash AS "requestHash", result, created_at AS "createdAt"
    FROM fields_operation_receipts WHERE operation_id = ${operationId}`))
  const row = rows[0]
  if (!row) return null
  const result = typeof row.result === 'string' ? (() => { try { return JSON.parse(row.result) as unknown } catch { return row.result } })() : row.result
  return Object.freeze({ kind: row.kind, principalScope: row.principalScope, requestHash: row.requestHash, result: freezeStorage(result) as T })
}
type FieldsReceiptInput = {
  operationId: string
  kind: string
  context: AuthorizedFieldsContext
  requestHash: string
  result: FieldStorageValue
}

export function fieldsReceiptWrite(input: FieldsReceiptInput) {
  return sql`INSERT INTO fields_operation_receipts (operation_id, kind, principal_scope, request_hash, result, created_at)
    VALUES (${input.operationId}, ${input.kind}, ${principalScope(input.context)}, ${input.requestHash},
      ${JSON.stringify(input.result)}, ${new Date().toISOString()})`
}

export async function writeFieldsReceipt(tx: FieldsTransaction, input: FieldsReceiptInput): Promise<void> {
  await tx.execute(fieldsReceiptWrite(input))
}
export function assertReceiptReplay(receipt: FieldsOperationReceipt, input: { kind: string; context: AuthorizedFieldsContext; requestHash: string }): void {
  if (receipt.kind !== input.kind || receipt.principalScope !== principalScope(input.context) || receipt.requestHash !== input.requestHash) {
    throw new FieldsLifecycleError('operation-conflict', 'operation id was already used with different input or scope')
  }
}

export interface FieldsBackupVerificationInput {
  readonly backupId: string
  readonly expectedScopeHash: string
  readonly corpusVersion: string
  readonly corpusHash: string
  readonly counts: Readonly<Record<string, number>>
}

export function verifyFieldsBackupManifest(input: FieldsBackupVerificationInput, manifest: FieldsBackupManifest): FieldsBackupManifest {
  if (
    !manifest
    || manifest.immutable !== true
    || manifest.id !== input.backupId
    || manifest.scopeHash !== input.expectedScopeHash
    || manifest.corpusVersion !== input.corpusVersion
    || manifest.corpusHash !== input.corpusHash
    || !Number.isSafeInteger(manifest.byteCount)
    || manifest.byteCount < 0
  ) throw new FieldsLifecycleError('backup-invalid', 'backup manifest does not match the destructive scope')
  const expected = JSON.stringify(Object.entries(input.counts).sort())
  if (!manifest.itemCounts || typeof manifest.itemCounts !== 'object' || Array.isArray(manifest.itemCounts)) {
    throw new FieldsLifecycleError('backup-invalid', 'backup counts do not cover the complete corpus')
  }
  const actual = JSON.stringify(Object.entries(manifest.itemCounts).sort())
  if (expected !== actual) throw new FieldsLifecycleError('backup-invalid', 'backup counts do not cover the complete corpus')
  return Object.freeze({ ...manifest, itemCounts: Object.freeze({ ...manifest.itemCounts }) })
}

export async function verifyFieldsBackup(
  tx: FieldsTransaction,
  input: FieldsBackupVerificationInput,
  backups: FieldsBackupStore,
): Promise<FieldsBackupManifest> {
  let manifest: FieldsBackupManifest
  try {
    manifest = await backups.verify(tx, input.backupId, input.expectedScopeHash, input.corpusVersion, input.corpusHash, input.counts)
  } catch {
    throw new FieldsLifecycleError('backup-invalid', 'backup manifest does not match the destructive scope')
  }
  return verifyFieldsBackupManifest(input, manifest)
}

export interface FieldsLifecycleReader { execute(query: SQLWrapper): Promise<unknown> }
export interface CodeFinalFieldGroup extends FieldGroup { readonly origin: 'code' }
export interface ResolvedFinalFieldGroup extends FieldGroup {
  readonly origin: 'code' | 'db'
  readonly version: number
  readonly revision: number
  readonly shadowedDbVersion?: number
}
export interface FieldPathMapping { readonly from: FieldPath; readonly to: FieldPath | null }
export type FieldGroupChangeStrategy =
  | { readonly kind: 'reject' }
  | { readonly kind: 'deactivate' }
  | { readonly kind: 'retainValues' }
  | { readonly kind: 'migrateValues'; readonly mappings: readonly FieldPathMapping[] }
  | { readonly kind: 'purgeValues'; readonly backupId: string }
export type FieldGroupPatch = Partial<Omit<FieldGroup, 'key'>>
export interface FieldDefinitionImpact {
  readonly token: string
  readonly groupKey: string
  readonly expectedVersion: number
  readonly authorizationPolicyVersion: string
  readonly valueCorpusVersion: string
  readonly valueCorpusHash: string
  readonly affectedCounts: Readonly<Record<string, number>>
  readonly incompatibilities: readonly string[]
}

interface FinalGroupRow extends Record<string, unknown> {
  key: string
  origin: 'code' | 'db' | 'import'
  version: number | string
  active: boolean | number
  currentRevision: number | string
  canonicalHash: string
  definition: unknown
  shadowedDbVersion: number | string | null
}
interface GroupNodeCorpusRow extends Record<string, unknown> {
  nodeId: string
  entityType: string
  entityId: string
  groupKey: string
  definitionRevision: number | string
  fieldKey: string
  path: string
  parentNodeId: string | null
  rowId: string | null
  layoutKey: string | null
  nodeKind: FieldValueNodeRow['nodeKind']
  ordinal: number | string
  isNull: boolean | number
  valueText: string | null
  valueNumber: string | number | null
  valueBoolean: boolean | number | null
  valueDateTime: string | null
  valueRef: string | null
  valueJson: string | null
}
interface GroupRevisionCorpusRow extends Record<string, unknown> {
  id: string
  entityType: string
  entityId: string
  definitionVersions: unknown
  values: unknown
  blockDocument: unknown | null
  parentRevisionId?: string
  parentAutosaveId?: string | null
  kind?: string
  retentionClass?: string | null
  createdAt?: string
  createdBy?: string
  sourceVersion?: string
}
interface GroupDocumentCorpusRow extends Record<string, unknown> {
  section: 'current' | 'reusable'
  identity: string
  entityType: string
  entityId: string | null
  version: number | string
  document: unknown
  definitionVersions: unknown
  parentRevisionId?: string
  deletedAt?: string | null
}
export interface GroupCorpus {
  readonly version: string
  readonly hash: string
  readonly nodes: readonly GroupNodeCorpusRow[]
  readonly revisions: readonly GroupRevisionCorpusRow[]
  readonly documents: readonly GroupDocumentCorpusRow[]
  readonly entityTypes: readonly string[]
  readonly counts: Readonly<Record<string, number>>
}

function lifecycleRows<Row extends Record<string, unknown>>(value: unknown): readonly Row[] {
  if (Array.isArray(value)) return value as Row[]
  if (typeof value === 'object' && value !== null && Array.isArray((value as { rows?: unknown }).rows)) return (value as { rows: Row[] }).rows
  throw new FieldsLifecycleError('integrity', 'database adapter returned an invalid row result')
}
async function lifecycleExecute<Row extends Record<string, unknown>>(db: FieldsLifecycleReader, query: SQLWrapper): Promise<readonly Row[]> {
  return lifecycleRows<Row>(await db.execute(query))
}
function lifecycleJson(value: unknown, field: string): unknown {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) as unknown } catch { throw new FieldsLifecycleError('integrity', `${field} contains invalid JSON`) }
}
function lifecycleBool(value: unknown): boolean { return value === true || value === 1 }
function lifecycleRecord(value: unknown, field: string): Record<string, unknown> {
  const parsed = lifecycleJson(value, field)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new FieldsLifecycleError('integrity', `${field} is malformed`)
  return parsed as Record<string, unknown>
}
function normalizeSubmittedFieldGroup(value: unknown): FieldGroup {
  try {
    return parseFieldGroupDefinition(value)
  } catch (error) {
    if (isFieldDefinitionVersionError(error)) throw new FieldsLifecycleError('validation', error.detail, error.field)
    throw error
  }
}
function resolvedFinalGroup(row: FinalGroupRow): ResolvedFinalFieldGroup {
  const definition = parseFieldGroupDefinition(lifecycleJson(row.definition, 'field group definition'))
  if (definition.key !== row.key) throw new FieldsLifecycleError('integrity', 'field group definition key mismatch')
  return Object.freeze({
    ...definition,
    active: lifecycleBool(row.active),
    origin: row.origin === 'code' ? 'code' : 'db',
    version: Number(row.version),
    revision: Number(row.currentRevision),
    ...(row.shadowedDbVersion === null ? {} : { shadowedDbVersion: Number(row.shadowedDbVersion) }),
  })
}
async function finalGroupRows(db: FieldsLifecycleReader, publishedOnly = false): Promise<readonly FinalGroupRow[]> {
  return lifecycleExecute<FinalGroupRow>(db, sql`SELECT key,origin,version,active,current_revision AS "currentRevision",canonical_hash AS "canonicalHash",definition,shadowed_db_version AS "shadowedDbVersion"
    FROM field_group_definitions
    ${publishedOnly ? sql`WHERE ${fieldsImportSessionIsVisible(sql`field_group_definitions.host_session_id`)}` : sql.empty()}
    ORDER BY key`)
}
async function finalGroupRow(db: FieldsLifecycleReader, key: string): Promise<FinalGroupRow | null> {
  const rows = await lifecycleExecute<FinalGroupRow>(db, sql`SELECT key,origin,version,active,current_revision AS "currentRevision",canonical_hash AS "canonicalHash",definition,shadowed_db_version AS "shadowedDbVersion" FROM field_group_definitions WHERE key=${key} LIMIT 1`)
  return rows[0] ?? null
}
function normalizedGroupKey(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9_]*$/.test(value)) throw new FieldsLifecycleError('validation', 'group key must be normalized', 'key')
  return value
}
function codeGroupDefinition(value: FieldGroup | CodeFinalFieldGroup | ResolvedFinalFieldGroup): FieldGroup {
  const { origin: _origin, version: _version, revision: _revision, shadowedDbVersion: _shadowedDbVersion, ...definition } = value as FieldGroup & {
    readonly origin?: unknown
    readonly version?: unknown
    readonly revision?: unknown
    readonly shadowedDbVersion?: unknown
  }
  return parseFieldGroupDefinition(definition)
}
export function defineFinalFieldGroup(definition: FieldGroup): CodeFinalFieldGroup {
  return Object.freeze({ ...codeGroupDefinition(definition), origin: 'code' })
}
export async function resolveFinalFieldGroups(db: FieldsLifecycleReader, input: { codeGroups?: readonly CodeFinalFieldGroup[]; publishedOnly?: boolean } = {}): Promise<ResolvedFinalFieldGroup[]> {
  const rows = await finalGroupRows(db, input.publishedOnly), output = new Map<string, ResolvedFinalFieldGroup>()
  for (const row of rows) output.set(row.key, resolvedFinalGroup(row))
  const seen = new Set<string>()
  for (const raw of input.codeGroups ?? []) {
    const definition = parseFieldGroupDefinition(raw)
    if (seen.has(definition.key)) throw new FieldsLifecycleError('validation', 'duplicate code field-group key', definition.key)
    seen.add(definition.key)
    const previous = output.get(definition.key)
    output.set(definition.key, Object.freeze({
      ...definition,
      origin: 'code',
      version: previous?.version ?? 1,
      revision: previous?.revision ?? 1,
      active: true,
      ...(previous?.origin === 'db' ? { shadowedDbVersion: previous.version } : previous?.shadowedDbVersion === undefined ? {} : { shadowedDbVersion: previous.shadowedDbVersion }),
    }))
  }
  return Object.freeze([...output.values()].sort((left, right) => (left.order ?? 0) - (right.order ?? 0) || left.key.localeCompare(right.key))) as ResolvedFinalFieldGroup[]
}

function objectMentionsGroup(value: unknown, groupKey: string): boolean {
  const parsed = lifecycleJson(value, 'document')
  const visit = (item: unknown): boolean => {
    if (Array.isArray(item)) return item.some(visit)
    if (typeof item !== 'object' || item === null) return false
    const record = item as Record<string, unknown>
    if (record.groupKey === groupKey) return true
    return Object.values(record).some(visit)
  }
  return visit(parsed)
}
function d1GroupReference(document: SQL, groupKey: string): SQL {
  return sql`WHERE EXISTS (SELECT 1 FROM json_each(definition_versions) AS pin
    WHERE typeof(pin.key) = 'text' AND pin.key IN (${groupKey}, ${`group:${groupKey}`}))
    OR EXISTS (SELECT 1 FROM json_tree(${document}) AS node
      WHERE node.key = 'groupKey' AND node.type = 'text' AND node.atom = ${groupKey})`
}

async function groupCorpus(db: FieldsLifecycleReader, groupKey: string, d1 = false, complete = false): Promise<GroupCorpus> {
  const audit = complete ? sql`,host_session_id AS "hostSessionId"` : sql.empty()
  const nodes = await lifecycleExecute<GroupNodeCorpusRow>(db, sql`SELECT node_id AS "nodeId",entity_type AS "entityType",entity_id AS "entityId",group_key AS "groupKey",definition_revision AS "definitionRevision",field_key AS "fieldKey",path,parent_node_id AS "parentNodeId",row_id AS "rowId",layout_key AS "layoutKey",node_kind AS "nodeKind",ordinal,is_null AS "isNull",value_text AS "valueText",value_number AS "valueNumber",value_boolean AS "valueBoolean",value_date_time AS "valueDateTime",value_ref AS "valueRef",value_json AS "valueJson" ${audit} FROM field_value_nodes WHERE group_key=${groupKey} ORDER BY entity_type,entity_id,path`)
  const revisionReferences = d1 ? d1GroupReference(sql`block_document`, groupKey) : sql.empty()
  const documentReferences = d1 ? d1GroupReference(sql`document`, groupKey) : sql.empty()
  const history = complete ? sql`, parent_revision_id AS "parentRevisionId", parent_autosave_id AS "parentAutosaveId", kind,
    retention_class AS "retentionClass", CAST(created_at AS TEXT) AS "createdAt", created_by AS "createdBy", source_version AS "sourceVersion"` : sql.empty()
  const revisionRows = await lifecycleExecute<GroupRevisionCorpusRow>(db, sql`SELECT id,entity_type AS "entityType",entity_id AS "entityId",definition_versions AS "definitionVersions","values" AS "values",block_document AS "blockDocument" ${audit} ${history} FROM field_revisions ${revisionReferences} ORDER BY entity_type,entity_id,id`)
  const revisions = revisionRows.filter((row) => {
    const versions = lifecycleRecord(row.definitionVersions, 'revision definitionVersions')
    return Object.hasOwn(versions, groupKey) || Object.hasOwn(versions, `group:${groupKey}`) || objectMentionsGroup(row.blockDocument, groupKey)
  })
  const parent = complete ? sql`, parent_revision_id AS "parentRevisionId"` : sql.empty()
  const deletion = complete ? sql`, CAST(deleted_at AS TEXT) AS "deletedAt"` : sql.empty()
  const currentDocuments = await lifecycleExecute<Record<string, unknown>>(db, sql`SELECT entity_type AS "entityType",entity_id AS "entityId",version,document,definition_versions AS "definitionVersions" ${audit} ${parent} FROM field_block_documents ${documentReferences} ORDER BY entity_type,entity_id`)
  const reusableDocuments = await lifecycleExecute<Record<string, unknown>>(db, sql`SELECT id,version,document,definition_versions AS "definitionVersions" ${audit} ${deletion} FROM field_reusable_blocks ${documentReferences} ORDER BY id`)
  const documents: GroupDocumentCorpusRow[] = []
  const mentions = (row: Record<string, unknown>) => {
    const pins = lifecycleRecord(row.definitionVersions, 'block definitionVersions')
    return Object.hasOwn(pins, groupKey) || Object.hasOwn(pins, `group:${groupKey}`) || objectMentionsGroup(row.document, groupKey)
  }
  for (const row of currentDocuments) if (mentions(row)) {
    documents.push({ section: 'current', identity: `${String(row.entityType)}:${String(row.entityId)}`, entityType: String(row.entityType), entityId: String(row.entityId), version: row.version as string | number, document: lifecycleJson(row.document, 'block document'), definitionVersions: lifecycleJson(row.definitionVersions, 'block definitionVersions'),
      ...(complete ? { parentRevisionId: String(row.parentRevisionId), hostSessionId: row.hostSessionId } : {}) })
  }
  for (const row of reusableDocuments) if (mentions(row)) {
    documents.push({ section: 'reusable', identity: String(row.id), entityType: 'reusableBlock', entityId: null, version: row.version as string | number, document: lifecycleJson(row.document, 'reusable document'), definitionVersions: lifecycleJson(row.definitionVersions, 'reusable definitionVersions'),
      ...(complete ? { deletedAt: row.deletedAt === null ? null : String(row.deletedAt), hostSessionId: row.hostSessionId } : {}) })
  }
  documents.sort((a,b)=>a.section.localeCompare(b.section)||a.identity.localeCompare(b.identity))
  const entityTypes = new Set<string>(nodes.map((row)=>row.entityType))
  for (const row of revisions) entityTypes.add(row.entityType)
  for (const row of documents) entityTypes.add(row.entityType)
  const entities = new Set(nodes.map((row)=>`${row.entityType}\u0000${row.entityId}`))
  const counts = Object.freeze({ nodes: nodes.length, entities: entities.size, revisions: revisions.length, documents: documents.length })
  const identity = {
    nodes: nodes.map((row)=>({nodeId:row.nodeId,entityType:row.entityType,entityId:row.entityId,path:row.path,revision:Number(row.definitionRevision)})),
    revisions: revisions.map((row)=>row.id),
    documents: documents.map((row)=>({section:row.section,identity:row.identity,version:row.version})),
  }
  const version = await fieldsRequestHash(identity)
  const hash = await fieldsRequestHash({nodes,revisions,documents})
  return Object.freeze({ version, hash, nodes:Object.freeze(nodes), revisions:Object.freeze(revisions), documents:Object.freeze(documents), entityTypes:Object.freeze([...entityTypes].sort()), counts })
}
function groupPaths(fields: readonly AnyFieldDefinition[], prefix: readonly (string|number)[] = []): ReadonlyMap<string, AnyFieldDefinition> {
  const output = new Map<string, AnyFieldDefinition>()
  const visit = (definitions: readonly AnyFieldDefinition[], parent: readonly (string|number)[]) => {
    for (const definition of definitions) {
      const path = [...parent, definition.key]
      output.set(JSON.stringify(path), definition)
      if (definition.type === 'group' || definition.type === 'repeater') visit((definition.settings as {fields:readonly AnyFieldDefinition[]}).fields,path)
      if (definition.type === 'flexible') for (const layout of (definition.settings as {layouts:readonly {key:string;fields:readonly AnyFieldDefinition[]}[]}).layouts) visit(layout.fields,[...path,layout.key])
    }
  }
  visit(fields,prefix)
  return output
}
async function groupIncompatibilities(current: FieldGroup, next: FieldGroup, corpus: GroupCorpus): Promise<readonly string[]> {
  if (corpus.nodes.length===0 && corpus.documents.length===0 && corpus.revisions.length===0) return Object.freeze([])
  const before=groupPaths(current.fields), after=groupPaths(next.fields), output:string[]=[]
  if (current.active && !next.active) output.push('deactivate-with-data')
  for(const [path,definition] of before){
    const replacement=after.get(path)
    if(!replacement) output.push(`removed:${path}`)
    else if(await fieldsRequestHash(definition)!==await fieldsRequestHash(replacement)) output.push(`changed:${path}`)
  }
  return Object.freeze([...new Set(output)].sort())
}
function groupTokenEncode(payload: Record<string,FieldStorageValue>):Promise<string>{
  const bytes=new TextEncoder().encode(JSON.stringify(payload)),hex=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')
  return fieldsRequestHash(payload).then(hash=>`${hex}.${hash}`)
}
async function groupTokenDecode(token:string):Promise<Record<string,unknown>>{
  const match=/^([a-f0-9]+)\.([a-f0-9]{64})$/i.exec(token)
  if(!match||match[1]!.length%2||match[1]!.length>128000)throw new FieldsLifecycleError('validation','field-group impact token is invalid')
  let value:unknown
  try{value=JSON.parse(new TextDecoder().decode(new Uint8Array(match[1]!.match(/../g)!.map(pair=>Number.parseInt(pair,16))))) as unknown}catch{throw new FieldsLifecycleError('validation','field-group impact token is invalid')}
  if(typeof value!=='object'||value===null||Array.isArray(value)||await fieldsRequestHash(value)!==match[2]!.toLowerCase())throw new FieldsLifecycleError('validation','field-group impact token integrity check failed')
  return value as Record<string,unknown>
}
function normalizeGroupStrategy(strategy:FieldGroupChangeStrategy):FieldGroupChangeStrategy{
  if (!strategy || typeof strategy !== 'object') throw new FieldsLifecycleError('validation', 'field-group strategy is required', 'strategy')
  if(strategy.kind==='reject'||strategy.kind==='deactivate'||strategy.kind==='retainValues')return Object.freeze({kind:strategy.kind})
  if(strategy.kind==='purgeValues'){
    if(!strategy.backupId||strategy.backupId.length>512)throw new FieldsLifecycleError('validation','backupId is required','strategy.backupId')
    return Object.freeze({kind:'purgeValues',backupId:strategy.backupId})
  }
  if(strategy.kind==='migrateValues'){
    if(!Array.isArray(strategy.mappings)||strategy.mappings.length>500)throw new FieldsLifecycleError('validation','field mappings must be bounded','strategy.mappings')
    const sources=new Set<string>(),targets=new Set<string>(),mappings=strategy.mappings.map((mapping,index)=>{
      if(!mapping||!isFieldMappingPath(mapping.from))throw new FieldsLifecycleError('validation','mapping source path is invalid',`strategy.mappings.${index}.from`)
      if(mapping.to!==null&&!isFieldMappingPath(mapping.to))throw new FieldsLifecycleError('validation','mapping destination path is invalid',`strategy.mappings.${index}.to`)
      const identity=JSON.stringify(mapping.from)
      if(sources.has(identity))throw new FieldsLifecycleError('validation','mapping source path is duplicated',`strategy.mappings.${index}.from`)
      sources.add(identity)
      if (mapping.to !== null) {
        const target = JSON.stringify(mapping.to)
        if (targets.has(target)) throw new FieldsLifecycleError('validation','mapping destination path is duplicated',`strategy.mappings.${index}.to`)
        targets.add(target)
      }
      return Object.freeze({from:Object.freeze([...mapping.from]),to:mapping.to===null?null:Object.freeze([...mapping.to])})
    })
    return Object.freeze({kind:'migrateValues',mappings:Object.freeze(mappings)})
  }
  throw new FieldsLifecycleError('validation','unknown field-group change strategy')
}

function isFieldMappingPath(path: unknown): path is FieldPath {
  return Array.isArray(path) && path.length > 0 && path.length <= 64 &&
    path.every(part => typeof part === 'string' && /^[a-z][a-z0-9_-]{0,127}$/.test(part))
}

export function groupDefinitionRef(key: string): EntityRef {
  return Object.freeze({ entityType: 'fields-group-definition', entityId: key })
}

interface FieldGroupCreateInput {
  codeGroups?: readonly CodeFinalFieldGroup[]
  operationId: string
}

export interface D1FieldGroupCreateInput extends FieldGroupCreateInput {
  prepareAuthority(db: Pick<D1Client, 'prepare'>, groupKey: string): readonly D1BatchItem[]
}

const fieldGroupCreateKind = 'fields:create-field-group'

async function normalizeGroupCreation(definition: FieldGroup, context: FieldsContext, input: FieldGroupCreateInput) {
  const normalized = normalizeSubmittedFieldGroup(definition)
  const key = normalizedGroupKey(normalized.key)
  const authorized = await assertFieldsAuthorized(context, 'manageDefinitions', groupDefinitionRef(key))
  const codeKeys = (input.codeGroups ?? []).map(group => group.key).sort()
  if (codeKeys.includes(key)) throw new FieldsLifecycleError('validation', 'effective field-group key is owned by code', key)
  const canonicalHash = await canonicalFieldGroupHash(normalized)
  const requestHash = await fieldsRequestHash({ kind: 'create-field-group', canonicalHash, codeKeys })
  return { key, normalized, authorized, canonicalHash, requestHash }
}

function groupCreationWrites(creation: Awaited<ReturnType<typeof normalizeGroupCreation>>) {
  const { key, normalized, canonicalHash } = creation
  const definition = JSON.stringify(normalized)
  const now = new Date().toISOString()
  return [
    sql`INSERT INTO field_group_definitions
      (key, origin, version, active, current_revision, canonical_hash, definition, created_at, updated_at)
      VALUES (${key}, 'db', 1, ${normalized.active}, 1, ${canonicalHash}, ${definition}, ${now}, ${now})`,
    sql`INSERT INTO field_definition_versions
      (group_key, revision, canonical_hash, definition, origin, created_at)
      VALUES (${key}, 1, ${canonicalHash}, ${definition}, 'db', ${now})`,
  ] as const
}

function groupCreationReceipt(input: FieldGroupCreateInput, creation: Awaited<ReturnType<typeof normalizeGroupCreation>>): FieldsReceiptInput {
  return {
    operationId: input.operationId,
    kind: fieldGroupCreateKind,
    context: creation.authorized,
    requestHash: creation.requestHash,
    result: { key: creation.key, version: 1, revision: 1 },
  }
}

export async function createFieldGroup(
  tx: FieldsTransaction,
  definition: FieldGroup,
  context: FieldsContext,
  input: FieldGroupCreateInput,
): Promise<ResolvedFinalFieldGroup> {
  assertActiveFieldsTransaction(tx)
  const creation = await normalizeGroupCreation(definition, context, input)
  const { key, authorized, normalized, requestHash } = creation
  const replay = await readFieldsReceipt(tx, input.operationId)
  if (replay) {
    assertReceiptReplay(replay, { kind: fieldGroupCreateKind, context: authorized, requestHash })
    const row = await finalGroupRow(tx, key)
    if (!row) throw new FieldsLifecycleError('integrity', 'committed group receipt has no definition')
    return resolvedFinalGroup(row)
  }
  if (await finalGroupRow(tx, key)) throw new FieldsLifecycleError('validation', 'field-group key already exists', key)
  for (const statement of groupCreationWrites(creation)) await tx.execute(statement)
  await writeFieldsReceipt(tx, groupCreationReceipt(input, creation))
  return Object.freeze({ ...normalized, origin: 'db', version: 1, revision: 1 })
}

function assertD1GroupBounds(definition: string): void {
  if (new TextEncoder().encode(definition).byteLength > 1_000_000) {
    throw new FieldsLifecycleError('validation', 'field group exceeds the D1 bound-value limit', 'definition')
  }
}

/** Prepare an authorized field group creation for a host-owned D1 batch. */
export async function prepareCreateFieldGroupD1(
  db: Pick<D1Client, 'execute' | 'prepare'>,
  definition: FieldGroup,
  context: FieldsContext,
  input: D1FieldGroupCreateInput,
): Promise<D1PreparedContribution<ResolvedFinalFieldGroup>> {
  const creation = await normalizeGroupCreation(definition, context, input)
  const { key, authorized, normalized, requestHash } = creation
  if (typeof input.operationId !== 'string' || !input.operationId || input.operationId.length > 256) {
    throw new FieldsLifecycleError('validation', 'operationId is required', 'operationId')
  }
  assertD1GroupBounds(JSON.stringify(normalized))
  if (typeof input.prepareAuthority !== 'function') {
    throw new FieldsLifecycleError('capability-unavailable', 'D1 group creation requires prepared host authority')
  }
  const authority = input.prepareAuthority(Object.freeze({ prepare: db.prepare.bind(db) }), key)
  if (!Array.isArray(authority) || authority.length === 0 || authority.length > 42) {
    throw new FieldsLifecycleError('capability-unavailable', 'D1 group creation requires bounded host authority')
  }

  const receipt = await readFieldsReceipt(db, input.operationId)
  if (receipt) assertReceiptReplay(receipt, { kind: fieldGroupCreateKind, context: authorized, requestHash })
  const current = await finalGroupRow(db, key)
  const receiptKey = sql`operation_id = ${input.operationId}`
  if (receipt) {
    const result = lifecycleRecord(receipt.result, 'field group creation receipt')
    if (Object.keys(result).length !== 3 || result.key !== key || result.version !== 1 || result.revision !== 1 ||
        !current || typeof current.definition !== 'string') {
      throw new FieldsLifecycleError('integrity', 'committed group receipt is unavailable')
    }
    const currentDefinition = resolvedFinalGroup(current)
    assertD1GroupBounds(current.definition)
    const guard = db.prepare(sql`SELECT CASE WHEN EXISTS (SELECT 1 FROM fields_operation_receipts
      WHERE ${receiptKey} AND kind = ${fieldGroupCreateKind} AND principal_scope = ${principalScope(authorized)}
        AND request_hash = ${requestHash}
        AND json_extract(result, '$.key') = ${key} AND json_extract(result, '$.version') = 1
        AND json_extract(result, '$.revision') = 1 AND (SELECT COUNT(*) FROM json_each(result)) = 3)
      AND EXISTS (SELECT 1 FROM field_group_definitions c JOIN field_definition_versions v
        ON v.group_key = c.key AND v.revision = c.current_revision AND v.canonical_hash = c.canonical_hash
        AND v.definition = c.definition
        WHERE c.key = ${key} AND c.origin = ${current.origin} AND c.version = ${Number(current.version)}
          AND c.active = ${lifecycleBool(current.active)} AND c.current_revision = ${Number(current.currentRevision)}
          AND c.canonical_hash = ${current.canonicalHash} AND c.definition = ${current.definition}
          AND c.shadowed_db_version IS ${current.shadowedDbVersion})
      THEN 1 ELSE json_extract('field-group replay evidence changed', '$') END AS ok`)
    return Object.freeze({ items: Object.freeze([guard, ...authority] as const), result: currentDefinition })
  }

  if (current) throw new FieldsLifecycleError('validation', 'field-group key already exists', key)
  const guard = db.prepare(sql`SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM field_group_definitions WHERE key = ${key})
    AND NOT EXISTS (SELECT 1 FROM fields_operation_receipts WHERE ${receiptKey})
    THEN 1 ELSE json_extract('field-group creation evidence changed', '$') END AS ok`)
  const writes = groupCreationWrites(creation).map(statement => db.prepare(statement))
  const record = db.prepare(fieldsReceiptWrite(groupCreationReceipt(input, creation)))
  const result: ResolvedFinalFieldGroup = Object.freeze({ ...normalized, origin: 'db', version: 1, revision: 1 })
  return Object.freeze({ items: Object.freeze([guard, ...authority, ...writes, record] as const), result })
}

interface FieldGroupChangeSources {
  readonly codeGroups?: readonly CodeFinalFieldGroup[]
}

export interface FieldsGroupMigrationEvent {
  readonly kind: 'fieldGroupValuesDropped'
  readonly operationId: string
  readonly principalId: string
  readonly groupKey: string
  readonly authorizationPolicyVersion: string
  readonly valueCorpusVersion: string
  readonly valueCorpusHash: string
  readonly affectedCounts: Readonly<Record<string, number>>
  readonly droppedPaths: readonly FieldPath[]
}

export interface FieldsGroupMigrationEffects {
  audit(tx: FieldsTransaction, event: FieldsGroupMigrationEvent): Promise<void>
  enqueue(tx: FieldsTransaction, event: FieldsGroupMigrationEvent): Promise<void>
}

type GroupMigrationStrategy = Extract<FieldGroupChangeStrategy, { kind: 'migrateValues' }>

async function assertGroupMigrationDrop(context: FieldsContext, groupKey: string, strategy: FieldGroupChangeStrategy) {
  if (strategy.kind === 'migrateValues' && strategy.mappings.some(mapping => mapping.to === null)) {
    await assertFieldsAuthorized(context, 'delete', groupDefinitionRef(groupKey))
  }
}

function assertGroupKeyWritable(key: string, sources: FieldGroupChangeSources): void {
  if (sources.codeGroups?.some(group => group.key === key)) {
    throw new FieldsLifecycleError('validation', 'code-owned field groups change only through registry reconciliation')
  }
}

async function previewGroupChange(
  db:FieldsLifecycleReader,
  key:string,
  expectedVersion:number,
  patch:FieldGroupPatch,
  strategyInput:FieldGroupChangeStrategy,
  context:FieldsContext,
  sources: FieldGroupChangeSources,
  d1: boolean,
):Promise<FieldDefinitionImpact>{
  const groupKey=normalizedGroupKey(key)
  await assertFieldsAuthorized(context,'manageDefinitions',groupDefinitionRef(groupKey))
  assertGroupKeyWritable(groupKey, sources)
  const row=await finalGroupRow(db,groupKey)
  if(!row)throw new FieldsLifecycleError('not-found','field-group definition is unavailable')
  const current=resolvedFinalGroup(row)
  if(current.origin==='code')throw new FieldsLifecycleError('validation','code-owned field groups change only through registry reconciliation')
  if(current.version!==expectedVersion)throw new FieldsLifecycleError('stale-version','field-group version changed')
  const strategy=normalizeGroupStrategy(strategyInput)
  await assertGroupMigrationDrop(context, groupKey, strategy)
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new FieldsLifecycleError('validation', 'field-group patch must be an object', 'patch')
  }
  const next=normalizeSubmittedFieldGroup({...codeGroupDefinition(current),...patch,key:groupKey,active:strategy.kind==='deactivate'?false:(patch.active??current.active)})
  const corpus=await groupCorpus(db,groupKey,d1,strategy.kind==='purgeValues')
  const migration=await assertDefinitionMigration(context,corpus.entityTypes.length?corpus.entityTypes:['fields-definition'])
  if (d1 && strategy.kind === 'purgeValues') await assertD1GroupPurgeSafety(db, groupKey, corpus)
  const incompatibilities=await groupIncompatibilities(current,next,corpus)
  if (strategy.kind === 'migrateValues') {
    if (d1) await assertD1GroupMigrationCorpus(db, groupKey)
    await planGroupValueMigration(db, current, next, current.revision, corpus, strategy, incompatibilities, context)
  }
  const payload:Record<string,FieldStorageValue>=Object.freeze({
    kind:'field-group-change',groupKey,expectedVersion,
    authorizationPolicyVersion:migration.policyVersion,
    valueCorpusVersion:corpus.version,valueCorpusHash:corpus.hash,
    affectedCounts:corpus.counts,
    nextDefinition:freezeStorage(next,'nextDefinition'),
    strategy:freezeStorage(strategy,'strategy'),
    incompatibilities:Object.freeze(incompatibilities),
    entityTypes:Object.freeze(corpus.entityTypes),
  })
  return Object.freeze({
    token:await groupTokenEncode(payload),groupKey,expectedVersion,
    authorizationPolicyVersion:migration.policyVersion,valueCorpusVersion:corpus.version,valueCorpusHash:corpus.hash,
    affectedCounts:corpus.counts,incompatibilities,
  })
}

export function previewFieldGroupChange(
  db: FieldsLifecycleReader,
  key: string,
  expectedVersion: number,
  patch: FieldGroupPatch,
  strategy: FieldGroupChangeStrategy,
  context: FieldsContext,
  sources: FieldGroupChangeSources = {},
): Promise<FieldDefinitionImpact> {
  return previewGroupChange(db, key, expectedVersion, patch, strategy, context, sources, false)
}

export type D1FieldGroupRetentionStrategy = Extract<FieldGroupChangeStrategy, { kind: 'reject' | 'retainValues' | 'deactivate' }>
type FieldGroupPurgeStrategy = Extract<FieldGroupChangeStrategy, { kind: 'purgeValues' }>
export type D1FieldGroupChangeStrategy = D1FieldGroupRetentionStrategy | GroupMigrationStrategy | FieldGroupPurgeStrategy

function assertD1FieldGroupChangeStrategy(strategy: D1FieldGroupChangeStrategy): void {
  if (strategy?.kind !== 'reject' && strategy?.kind !== 'retainValues' && strategy?.kind !== 'deactivate' && strategy?.kind !== 'migrateValues' && strategy?.kind !== 'purgeValues') {
    throw new FieldsLifecycleError('capability-unavailable', 'unknown D1 field-group change strategy')
  }
}

export async function previewFieldGroupChangeD1(
  db: Pick<D1Client, 'execute'>,
  key: string,
  expectedVersion: number,
  patch: FieldGroupPatch,
  strategy: D1FieldGroupChangeStrategy,
  context: FieldsContext,
  sources: FieldGroupChangeSources = {},
): Promise<FieldDefinitionImpact> {
  assertD1FieldGroupChangeStrategy(strategy)
  return previewGroupChange(db, key, expectedVersion, patch, strategy, context, sources, true)
}

function corpusNode(row:GroupNodeCorpusRow):FieldValueNodeRow{return Object.freeze({
  nodeId:row.nodeId,entityType:row.entityType,entityId:row.entityId,groupKey:row.groupKey,definitionRevision:Number(row.definitionRevision),fieldKey:row.fieldKey,path:row.path,parentNodeId:row.parentNodeId,rowId:row.rowId,layoutKey:row.layoutKey,nodeKind:row.nodeKind,ordinal:Number(row.ordinal),isNull:row.isNull===true||row.isNull===1,valueText:row.valueText,valueNumber:row.valueNumber===null?null:Number(row.valueNumber),valueBoolean:row.valueBoolean===null?null:row.valueBoolean===true||row.valueBoolean===1,valueDateTime:row.valueDateTime,valueRef:row.valueRef,valueJson:row.valueJson,
})}
function pathKey(path:FieldPath):string{return JSON.stringify(path)}
function deepClone(value:unknown):unknown{if(value===null||typeof value!=='object')return value;if(Array.isArray(value))return value.map(deepClone);const out:Record<string,unknown>={};for(const [key,child] of Object.entries(value as Record<string,unknown>))out[key]=deepClone(child);return out}
function pathGet(root:unknown,path:FieldPath):{present:boolean;value:unknown}{let current:unknown=root;for(const segment of path){if(typeof segment==='number'){if(!Array.isArray(current)||segment<0||segment>=current.length)return{present:false,value:undefined};current=current[segment]}else{if(typeof current!=='object'||current===null||Array.isArray(current)||!Object.prototype.hasOwnProperty.call(current,segment))return{present:false,value:undefined};current=(current as Record<string,unknown>)[segment]}}return{present:true,value:current}}
function pathDelete(root:unknown,path:FieldPath):void{if(path.length===0)return;let current:unknown=root;for(let i=0;i<path.length-1;i++){const segment=path[i]!;if(typeof segment==='number'){if(!Array.isArray(current)||segment<0||segment>=current.length)return;current=current[segment]}else{if(typeof current!=='object'||current===null||Array.isArray(current))return;current=(current as Record<string,unknown>)[segment]}}const last=path[path.length-1]!;if(typeof last==='number'){if(Array.isArray(current)&&last>=0&&last<current.length)current.splice(last,1)}else if(typeof current==='object'&&current!==null&&!Array.isArray(current))delete (current as Record<string,unknown>)[last]}
function pathSet(root:unknown,path:FieldPath,value:unknown):void{if(path.length===0)throw new FieldsLifecycleError('validation','mapping destination path must not be empty');let current:unknown=root;for(let i=0;i<path.length-1;i++){const segment=path[i]!,next=path[i+1]!;if(typeof segment==='number'){if(!Array.isArray(current)||segment<0)throw new FieldsLifecycleError('validation','mapping destination crosses a non-array value');while(current.length<=segment)current.push(typeof next==='number'?[]:{});if(current[segment]===null||typeof current[segment]!=='object')current[segment]=typeof next==='number'?[]:{};current=current[segment]}else{if(typeof current!=='object'||current===null||Array.isArray(current))throw new FieldsLifecycleError('validation','mapping destination crosses a non-object value');const record=current as Record<string,unknown>;if(record[segment]===undefined)record[segment]=typeof next==='number'?[]:{};if(record[segment]===null||typeof record[segment]!=='object')record[segment]=typeof next==='number'?[]:{};current=record[segment]}}const last=path[path.length-1]!;if(typeof last==='number'){if(!Array.isArray(current)||last<0)throw new FieldsLifecycleError('validation','mapping destination is not an array');while(current.length<last)current.push(null);current[last]=deepClone(value)}else{if(typeof current!=='object'||current===null||Array.isArray(current))throw new FieldsLifecycleError('validation','mapping destination is not an object');(current as Record<string,unknown>)[last]=deepClone(value)}}
function fieldMappingOccurrences(value: unknown, path: FieldPath, rowIds: readonly string[] = []): readonly { value: unknown; rowIds: readonly string[] }[] {
  if (path.length === 0) return [{ value, rowIds }]
  if (Array.isArray(value)) {
    return value.flatMap(item => {
      if (!item || typeof item !== 'object') return []
      const { rowId, layoutKey, values } = item as Record<string, unknown>
      if (typeof rowId !== 'string') return []
      if (typeof layoutKey === 'string' && layoutKey !== path[0]) return []
      return fieldMappingOccurrences(values, typeof layoutKey === 'string' ? path.slice(1) : path, [...rowIds, rowId])
    })
  }
  const [field, ...rest] = path
  const child = pathGet(value, [field!])
  return child.present ? fieldMappingOccurrences(child.value, rest, rowIds) : []
}

function mappedFieldPath(root: unknown, logical: FieldPath, rowIds: readonly string[], layoutTargets?: Map<object, string>): FieldPath | null {
  const result: (string | number)[] = []
  let current = root
  let cursor = 0
  for (let index = 0; index < logical.length; index++) {
    if (Array.isArray(current)) {
      const rowIndex = current.findIndex(row => row?.rowId === rowIds[cursor])
      if (rowIndex < 0 || cursor >= rowIds.length) return null
      const row = current[rowIndex]
      if (typeof row.layoutKey === 'string') {
        if (layoutTargets) {
          const layout = logical[index]
          const previous = layoutTargets.get(row)
          if (typeof layout !== 'string' || (previous !== undefined && previous !== layout)) return null
          layoutTargets.set(row, layout)
          row.layoutKey = layout
        }
        index++
      }
      cursor++
      result.push(rowIndex, 'values')
      current = row.values
    }
    const segment = logical[index]
    if (segment === undefined) return null
    result.push(segment)
    current = pathGet(current, [segment]).value
  }
  return cursor === rowIds.length ? result : null
}

function applyMappings(values: FieldValueMap, mappings: readonly FieldPathMapping[]): FieldValueMap {
  const output = deepClone(values) as Record<string, unknown>
  const byDepth = new Map<number, FieldPathMapping[]>()
  for (const mapping of mappings) {
    const layer = byDepth.get(mapping.from.length) ?? []
    layer.push(mapping)
    byDepth.set(mapping.from.length, layer)
  }
  const layoutTargets = new Map<object, string>()
  for (const [depth, layer] of [...byDepth].sort(([left], [right]) => left - right)) {
    const edits = layer.flatMap(mapping => {
      const parent = mappings.filter(candidate => candidate.from.length < depth && candidate.from.every((part, index) => part === mapping.from[index]))
        .sort((left, right) => right.from.length - left.from.length)[0]
      const sourcePath = parent ? parent.to && [...parent.to, ...mapping.from.slice(parent.from.length)] : mapping.from
      return fieldMappingOccurrences(values, mapping.from).map(occurrence => ({ ...occurrence, sourcePath, targetPath: mapping.to }))
    })
    for (const edit of edits) {
      const from = edit.sourcePath && mappedFieldPath(output, edit.sourcePath, edit.rowIds)
      if (from) pathDelete(output, from)
    }
    for (const edit of edits) {
      if (!edit.targetPath) continue
      const to = mappedFieldPath(output, edit.targetPath, edit.rowIds, layoutTargets)
      if (!to) throw new FieldsLifecycleError('validation', 'mapping cannot resolve one destination for the repeated row', pathKey(edit.targetPath))
      if (pathGet(output, to).present) throw new FieldsLifecycleError('validation', 'mapping destination already contains a retained value', pathKey(edit.targetPath))
      pathSet(output, to, edit.value)
    }
  }
  return Object.freeze(output)
}
function ensureMappings(current:FieldGroup,next:FieldGroup,strategy:GroupMigrationStrategy,incompatibilities:readonly string[],sourceDefinitions:readonly FieldGroup[]=[]):void{
  const before=new Set([current,...sourceDefinitions].flatMap(definition=>[...groupPaths(definition.fields).keys()])),after=groupPaths(next.fields),mappingBySource=new Map(strategy.mappings.map(mapping=>[pathKey(mapping.from),mapping]))
  for(const issue of incompatibilities){const raw=issue.slice(issue.indexOf(':')+1),mapping=mappingBySource.get(raw);if(!mapping)throw new FieldsLifecycleError('validation',`migration does not cover ${issue}`);if(mapping.to!==null&&!after.has(pathKey(mapping.to)))throw new FieldsLifecycleError('validation',`migration target for ${issue} does not exist`)}
  for(const mapping of strategy.mappings){if(!before.has(pathKey(mapping.from)))throw new FieldsLifecycleError('validation','migration source path does not exist',pathKey(mapping.from));if(mapping.to!==null&&!after.has(pathKey(mapping.to)))throw new FieldsLifecycleError('validation','migration target path does not exist',pathKey(mapping.to))}
}
type MappedGroupValueValidator = (values: FieldValueMap) => Promise<FieldValueMap>
async function prepareMigratedNodes(db: FieldsLifecycleReader, groupKey: string, next: FieldGroup, nextRevision: number,
  corpus: GroupCorpus, mappings: readonly FieldPathMapping[], context: FieldsContext, validate: MappedGroupValueValidator) {
  const buckets = new Map<string, GroupNodeCorpusRow[]>()
  for (const row of corpus.nodes) {
    const identity = JSON.stringify([row.entityType, row.entityId])
    const bucket = buckets.get(identity) ?? []
    bucket.push(row)
    buckets.set(identity, bucket)
  }
  const sourceDefinitions = new Map<number, FieldGroup>()
  const result: FieldValueNodeRow[] = []
  const cloneResolver = context.cloneResolver
  for (const rows of buckets.values()) {
    const { entityType, entityId } = rows[0]!
    const oldRevision = Number(rows[0]!.definitionRevision)
    if (rows.some(row => Number(row.definitionRevision) !== oldRevision)) {
      throw new FieldsLifecycleError('integrity', 'current group value tree mixes immutable definition revisions')
    }
    const old = sourceDefinitions.get(oldRevision) ?? (await resolveFieldDefinitionVersion(db, groupKey, oldRevision)).definition
    sourceDefinitions.set(oldRevision, old)
    const decoded = decodeFieldValueNodes(old, rows.map(corpusNode), { definitionRevision: oldRevision, cloneResolver })
    const migrated = await validate(applyMappings(decoded, mappings))
    const ids = new Map(rows.map(row => [row.path, row.nodeId]))
    result.push(...encodeFieldValueNodes(next, migrated, { entityType, entityId, definitionRevision: nextRevision, cloneResolver,
      nodeIdForPath(path) {
        const id = ids.get(path) ?? crypto.randomUUID()
        ids.set(path, id)
        return id
      },
    }))
  }
  return { rows: result, sourceDefinitions: [...sourceDefinitions.values()] }
}

async function migrateGroupInDocument(value: unknown, groupKey: string, nextRevision: number, mappings: readonly FieldPathMapping[],
  validate: MappedGroupValueValidator): Promise<unknown> {
  async function walk(item: unknown): Promise<unknown> {
    if (Array.isArray(item)) return Promise.all(item.map(walk))
    if (!item || typeof item !== 'object') return item
    const record = item as Record<string, unknown>, output: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(record)) output[key] = await walk(child)
    if (record.groupKey === groupKey && record.values && typeof record.values === 'object' && !Array.isArray(record.values)) {
      output.definitionRevision = nextRevision
      output.values = await validate(applyMappings(record.values as FieldValueMap, mappings))
    }
    return output
  }
  return walk(lifecycleJson(value, 'block document'))
}
function definitionVersionsWithGroup(value:unknown,groupKey:string,revision:number):Readonly<Record<string,unknown>>{const source=lifecycleRecord(value,'definitionVersions'),out={...source};if(Object.prototype.hasOwnProperty.call(out,`group:${groupKey}`))out[`group:${groupKey}`]=revision;if(Object.prototype.hasOwnProperty.call(out,groupKey))out[groupKey]=revision;return Object.freeze(out)}

async function planGroupValueMigration(db: FieldsLifecycleReader, current: FieldGroup, next: FieldGroup, revision: number,
  corpus: GroupCorpus, strategy: GroupMigrationStrategy, incompatibilities: readonly string[], context: FieldsContext) {
  const { __fieldBlockLifecycleInternals: blocks } = await import('./blocks.js')
  const validate = async (values: FieldValueMap) => {
    try { return await blocks.validateBlockFieldMap(next.fields, values, context, `migration.${next.key}`) }
    catch (error) {
      if (isFieldValidationError(error)) throw new FieldsLifecycleError('validation', error.detail, error.field)
      throw error
    }
  }
  const { rows, sourceDefinitions } = await prepareMigratedNodes(db, next.key, next, revision, corpus, strategy.mappings, context, validate)
  ensureMappings(current, next, strategy, incompatibilities, sourceDefinitions)
  const documents: SQL[] = []
  for (const entry of corpus.documents) {
    const document = JSON.stringify(await migrateGroupInDocument(entry.document, next.key, revision, strategy.mappings, validate))
    const versions = JSON.stringify(definitionVersionsWithGroup(entry.definitionVersions, next.key, revision))
    const now = new Date().toISOString()
    documents.push(entry.section === 'current'
      ? sql`UPDATE field_block_documents SET document=${document},definition_versions=${versions},version=version+1,updated_at=${now} WHERE entity_type=${entry.entityType} AND entity_id=${entry.entityId}`
      : sql`UPDATE field_reusable_blocks SET document=${document},definition_versions=${versions},version=version+1,updated_at=${now} WHERE id=${entry.identity}`)
  }
  const beforeEntities = new Map(corpus.nodes.map(({ entityType, entityId }) => [JSON.stringify([entityType, entityId]), { entityType, entityId }]))
  return { rows, documents, beforeEntities: [...beforeEntities.values()] }
}

const groupMigrationNodeColumns = ['node_id','entity_type','entity_id','group_key','definition_revision','field_key','path','parent_node_id',
  'row_id','layout_key','node_kind','ordinal','is_null','value_text','value_number','value_boolean','value_date_time','value_ref',
  'value_json','created_at','updated_at'] as const
function groupMigrationNodeValues(row: FieldValueNodeRow, now: string): readonly unknown[] {
  return [row.nodeId,row.entityType,row.entityId,row.groupKey,row.definitionRevision,row.fieldKey,row.path,row.parentNodeId,
    row.rowId,row.layoutKey,row.nodeKind,row.ordinal,row.isNull,row.valueText,row.valueNumber,row.valueBoolean,
    row.valueDateTime,row.valueRef,row.valueJson,now,now]
}
function groupMigrationNodeInsert(rows: SQL) {
  return sql`INSERT INTO field_value_nodes (${sql.join(groupMigrationNodeColumns.map(name => sql.identifier(name)), sql`, `)}) ${rows}`
}
async function applyGroupValueMigration(tx: FieldsTransaction, groupKey: string, changes: Awaited<ReturnType<typeof planGroupValueMigration>>) {
  if (changes.beforeEntities.length > 0) {
    const [ownership] = await lifecycleExecute(tx, sql`SELECT ${noForeignGroupChildren(groupKey)} AS safe`)
    if (!lifecycleBool(ownership?.safe)) throw new FieldsLifecycleError('corpus-drift', 'field-group migration has foreign child nodes')
    for (const { entityType, entityId } of changes.beforeEntities) {
      await tx.execute(sql`DELETE FROM field_value_nodes WHERE group_key = ${groupKey} AND entity_type = ${entityType} AND entity_id = ${entityId}`)
    }
    const now = new Date().toISOString()
    for (const row of changes.rows) {
      await tx.execute(groupMigrationNodeInsert(sql`VALUES (${sql.join(groupMigrationNodeValues(row, now).map(value => sql`${value}`), sql`, `)})`))
    }
  }
  for (const write of changes.documents) await tx.execute(write)
}
async function purgeGroupCorpus(tx:FieldsTransaction,groupKey:string,corpus:GroupCorpus):Promise<void>{await tx.execute(sql`DELETE FROM field_value_nodes WHERE group_key=${groupKey}`);for(const revision of corpus.revisions)await tx.execute(sql`DELETE FROM field_revisions WHERE id=${revision.id}`);for(const document of corpus.documents){if(document.section==='current')await tx.execute(sql`DELETE FROM field_block_documents WHERE entity_type=${document.entityType} AND entity_id=${document.entityId}`);else await tx.execute(sql`DELETE FROM field_reusable_blocks WHERE id=${document.identity}`)}}

function groupCountsEqual(left:Readonly<Record<string,number>>,right:unknown):boolean{if(typeof right!=='object'||right===null||Array.isArray(right))return false;const normalized:Record<string,number>={};for(const [key,value] of Object.entries(right as Record<string,unknown>)){const number=Number(value);if(!Number.isSafeInteger(number)||number<0)return false;normalized[key]=number}return JSON.stringify(Object.entries(left).sort())===JSON.stringify(Object.entries(normalized).sort())}
function parseTokenGroupDefinition(value:unknown,groupKey:string):FieldGroup{const definition=normalizeSubmittedFieldGroup(value);if(definition.key!==groupKey)throw new FieldsLifecycleError('validation','impact token field-group key mismatch');return definition}
function groupStrategyEqual(left:FieldGroupChangeStrategy,right:unknown):boolean{try{return JSON.stringify(freezeStorage(left,'strategy'))===JSON.stringify(freezeStorage(right,'strategy'))}catch{return false}}

const fieldGroupChangeKind = 'fields:apply-field-group-change'

async function planFieldGroupChange(
  db:FieldsLifecycleReader,
  impactToken:string,
  strategyInput:FieldGroupChangeStrategy,
  operationId:string,
  context:FieldsContext,
  sources:FieldGroupChangeSources,
  d1BeforeRead?: (key: string) => Promise<void>,
){
  const token=await groupTokenDecode(impactToken)
  if(token.kind!=='field-group-change'||typeof token.groupKey!=='string')throw new FieldsLifecycleError('validation','field-group impact token has wrong operation kind')
  const groupKey=normalizedGroupKey(token.groupKey),strategy=normalizeGroupStrategy(strategyInput)
  if(!groupStrategyEqual(strategy,token.strategy))throw new FieldsLifecycleError('operation-conflict','field-group strategy differs from preview')
  const authorized=await assertFieldsAuthorized(context,'manageDefinitions',groupDefinitionRef(groupKey))
  await assertGroupMigrationDrop(context, groupKey, strategy)
  await d1BeforeRead?.(groupKey)
  assertGroupKeyWritable(groupKey, sources)
  const entityTypes=Array.isArray(token.entityTypes)?token.entityTypes.map((value,index)=>{if(typeof value!=='string'||!value||value.length>256)throw new FieldsLifecycleError('validation','impact token entity type is invalid',`entityTypes.${index}`);return value}):[]
  const migration=await assertDefinitionMigration(context,entityTypes.length?entityTypes:['fields-definition'])
  if(token.authorizationPolicyVersion!==migration.policyVersion)throw new FieldsLifecycleError('corpus-drift','authorization policy changed since preview')
  const requestHash=await fieldsRequestHash({impactToken,strategy})
  const replay=await readFieldsReceipt(db,operationId)
  if(replay)assertReceiptReplay(replay,{kind:fieldGroupChangeKind,context:authorized,requestHash})
  const row=await finalGroupRow(db,groupKey)
  if(row?.origin==='code')throw new FieldsLifecycleError('validation','code-owned field groups change only through registry reconciliation')
  if(replay)return { replay: true as const, row, result: row ? resolvedFinalGroup(row) : null }
  if(!row)throw new FieldsLifecycleError('not-found','field-group definition is unavailable')
  const current=resolvedFinalGroup(row)
  if(Number(token.expectedVersion)!==current.version)throw new FieldsLifecycleError('stale-version','field-group version changed')
  const corpus=await groupCorpus(db,groupKey,d1BeforeRead !== undefined,strategy.kind==='purgeValues')
  if(token.valueCorpusVersion!==corpus.version||token.valueCorpusHash!==corpus.hash||!groupCountsEqual(corpus.counts,token.affectedCounts))throw new FieldsLifecycleError('corpus-drift','field-group value corpus changed since preview')
  if(JSON.stringify([...corpus.entityTypes].sort())!==JSON.stringify([...entityTypes].sort()))throw new FieldsLifecycleError('corpus-drift','field-group authorization scope changed since preview')
  const next=parseTokenGroupDefinition(token.nextDefinition,groupKey)
  if (strategy.kind === 'deactivate' && next.active) throw new FieldsLifecycleError('validation', 'deactivation requires an inactive definition')
  const incompatibilities=await groupIncompatibilities(current,next,corpus)
  const tokenIncompatibilities=Array.isArray(token.incompatibilities)?token.incompatibilities.map(String).sort():[]
  if(JSON.stringify([...incompatibilities].sort())!==JSON.stringify(tokenIncompatibilities))throw new FieldsLifecycleError('corpus-drift','field-group compatibility facts changed since preview')
  if(strategy.kind==='reject'&&incompatibilities.length>0)throw new FieldsLifecycleError('validation','reject strategy cannot apply an incompatible field-group change')

  const nextHash=await canonicalFieldGroupHash(next),definitionChanged=nextHash!==row.canonicalHash
  const nextRevision=definitionChanged?current.revision+1:current.revision
  const nextVersion=current.version+1
  const result:ResolvedFinalFieldGroup=Object.freeze({...next,origin:'db',version:nextVersion,revision:nextRevision,...(current.shadowedDbVersion===undefined?{}:{shadowedDbVersion:current.shadowedDbVersion})})
  return { replay: false as const, row, current, next, nextHash, definitionChanged, nextRevision, nextVersion,
    result, groupKey, strategy, corpus, migration, authorized, requestHash, incompatibilities }
}

type NewFieldGroupChange = Extract<Awaited<ReturnType<typeof planFieldGroupChange>>, { replay: false }>

function groupChangeRevisionWrite(plan: NewFieldGroupChange): SQL | undefined {
  if (!plan.definitionChanged) return undefined
  const { groupKey, nextRevision, nextHash, next } = plan
  return sql`INSERT INTO field_definition_versions (group_key,revision,canonical_hash,definition,origin,created_at)
    VALUES (${groupKey},${nextRevision},${nextHash},${JSON.stringify(next)},'db',${new Date().toISOString()})`
}

function groupChangeCurrentWrite(plan: NewFieldGroupChange): SQL {
  const { groupKey, nextVersion, nextRevision, nextHash, next, current } = plan
  return sql`UPDATE field_group_definitions SET version=${nextVersion},active=${next.active},current_revision=${nextRevision},
    canonical_hash=${nextHash},definition=${JSON.stringify(next)},updated_at=${new Date().toISOString()} WHERE key=${groupKey} AND version=${current.version}`
}

function groupChangeReceipt(operationId: string, plan: NewFieldGroupChange): FieldsReceiptInput {
  return { operationId, kind: fieldGroupChangeKind, context: plan.authorized, requestHash: plan.requestHash,
    result: { key: plan.groupKey, version: plan.nextVersion, revision: plan.nextRevision } }
}

function groupMigrationEvent(plan: NewFieldGroupChange, operationId: string): FieldsGroupMigrationEvent | null {
  if (plan.strategy.kind !== 'migrateValues') return null
  const droppedPaths = plan.strategy.mappings.filter(mapping => mapping.to === null).map(mapping => mapping.from)
  if (droppedPaths.length === 0) return null
  return Object.freeze({ kind: 'fieldGroupValuesDropped', operationId, principalId: plan.authorized.principal.id,
    groupKey: plan.groupKey, authorizationPolicyVersion: plan.migration.policyVersion, valueCorpusVersion: plan.corpus.version,
    valueCorpusHash: plan.corpus.hash, affectedCounts: plan.corpus.counts, droppedPaths: Object.freeze(droppedPaths) })
}

export async function applyFieldGroupChange(
  tx:FieldsTransaction,
  impactToken:string,
  strategyInput:FieldGroupChangeStrategy,
  operationId:string,
  context:FieldsContext,
  destructive?:FieldsDestructiveDependencies,
  sources:FieldGroupChangeSources & { readonly migrationEffects?: FieldsGroupMigrationEffects }={},
):Promise<ResolvedFinalFieldGroup|null>{
  assertActiveFieldsTransaction(tx)
  const plan=await planFieldGroupChange(tx,impactToken,strategyInput,operationId,context,sources)
  if(plan.replay)return plan.result
  const { groupKey, next, nextRevision, corpus, strategy, migration, authorized } = plan
  const event = groupMigrationEvent(plan, operationId)
  if (event && !sources.migrationEffects) throw new FieldsLifecycleError('capability-unavailable','field value drops require audit and outbox effects')
  const changes = strategy.kind === 'migrateValues'
    ? await planGroupValueMigration(tx, plan.current, next, nextRevision, corpus, strategy, plan.incompatibilities, context)
    : null
  const revision = groupChangeRevisionWrite(plan)
  if(revision)await tx.execute(revision)

  if(changes){
    if (event && sources.migrationEffects) {
      await sources.migrationEffects.audit(tx, event)
      await sources.migrationEffects.enqueue(tx, event)
    }
    await applyGroupValueMigration(tx, groupKey, changes)
  }else if(strategy.kind==='purgeValues'){
    if(!destructive)throw new FieldsLifecycleError('backup-invalid','destructive dependencies are required')
    const scopeHash=await fieldsRequestHash({definitionKind:'group',definitionKey:groupKey,strategy,authorizationPolicyVersion:migration.policyVersion,corpusVersion:corpus.version,corpusHash:corpus.hash,previewToken:impactToken,affectedCounts:corpus.counts})
    const backup=await verifyFieldsBackup(tx,{backupId:strategy.backupId,expectedScopeHash:scopeHash,corpusVersion:corpus.version,corpusHash:corpus.hash,counts:corpus.counts},destructive.backups)
    const event:FieldsDestructiveEvent=Object.freeze({operationId,principalId:authorized.principal.id,definitionKind:'group',definitionKey:groupKey,strategy:freezeStorage(strategy,'strategy'),authorizationPolicyVersion:migration.policyVersion,corpusVersion:corpus.version,corpusHash:corpus.hash,previewToken:impactToken,affectedCounts:corpus.counts,backup})
    await destructive.effects.audit.record(tx,event)
    await destructive.effects.outbox.enqueue(tx,event)
    await purgeGroupCorpus(tx,groupKey,corpus)
  }

  await tx.execute(groupChangeCurrentWrite(plan))
  await writeFieldsReceipt(tx,groupChangeReceipt(operationId,plan))
  return plan.result
}

type GroupD1Db = Pick<D1Client, 'execute' | 'prepare'>

export interface D1FieldGroupChangeDependencies extends FieldGroupChangeSources {
  prepareAuthority(db: GroupD1Db, groupKey: string): readonly D1BatchItem[] | Promise<readonly D1BatchItem[]>
  readonly migrationEffects?: {
    prepareAudit(db: Pick<D1Client, 'prepare'>, event: FieldsGroupMigrationEvent): readonly D1BatchItem[] | Promise<readonly D1BatchItem[]>
    prepareOutbox(db: Pick<D1Client, 'prepare'>, event: FieldsGroupMigrationEvent): readonly D1BatchItem[] | Promise<readonly D1BatchItem[]>
  }
  readonly purgeEffects?: {
    prepareBackup(db: Pick<D1Client, 'prepare'>, input: FieldsBackupVerificationInput & { readonly groupKey: string; readonly payload: FieldsBackupPayload }):
      Promise<{ readonly manifest: FieldsBackupManifest; readonly items: readonly D1BatchItem[] }>
    prepareAudit(db: Pick<D1Client, 'prepare'>, event: FieldsDestructiveEvent): readonly D1BatchItem[] | Promise<readonly D1BatchItem[]>
    prepareOutbox(db: Pick<D1Client, 'prepare'>, event: FieldsDestructiveEvent): readonly D1BatchItem[] | Promise<readonly D1BatchItem[]>
  }
}

const groupD1Dialect = new SQLiteSyncDialect()
const groupD1Encoder = new TextEncoder()
const groupD1BoundValueBytes = 1_000_000

function assertGroupD1StatementBounds(statement: SQLWrapper): void {
  const query = groupD1Dialect.sqlToQuery(statement.getSQL())
  if (query.params.length > 100 || groupD1Encoder.encode(query.sql).byteLength > 100_000 ||
      query.params.some(value => typeof value === 'string' && groupD1Encoder.encode(value).byteLength > groupD1BoundValueBytes)) {
    throw new FieldsLifecycleError('validation', 'field-group evidence exceeds the D1 statement limit', 'd1BoundValueBytes')
  }
}

function groupD1ExpectedRows(rows: readonly Record<string, unknown>[], names: readonly string[]): SQL {
  const extracts = sql.join(names.map((_, index) => sql`json_extract(value, ${sql.raw(`'$[${index}]'`)})`), sql`, `)
  const sources: SQL[] = []
  let chunk: string[] = []
  let bytes = 2
  function flushChunk() {
    if (!chunk.length) return
    sources.push(sql`SELECT ${extracts} FROM json_each(${`[${chunk.join(',')}]`})`)
    chunk = []
    bytes = 2
  }
  for (const row of rows) {
    const values = names.map(name => row[name])
    const json = JSON.stringify(values)
    const size = groupD1Encoder.encode(json).byteLength
    if (size + 2 > groupD1BoundValueBytes) {
      flushChunk()
      sources.push(sql`SELECT ${sql.join(values.map(value => sql`${value}`), sql`, `)}`)
    } else {
      if (bytes + size + Number(chunk.length > 0) > groupD1BoundValueBytes) flushChunk()
      bytes += size + Number(chunk.length > 0)
      chunk.push(json)
    }
  }
  flushChunk()
  return sql.join(sources, sql` UNION ALL `)
}

function exactGroupRows(statement: SQLWrapper, rows: readonly Record<string, unknown>[]): SQL {
  if (rows.length === 0) {
    return sql`SELECT CASE WHEN NOT EXISTS (${statement}) THEN 1 ELSE json_extract('field-group snapshot drift', '$') END AS ok`
  }
  const names = Object.keys(rows[0]!)
  const columns = sql.join(names.map(name => sql.identifier(name)), sql`, `)
  return sql`WITH actual AS (${statement}),
    expected (${columns}) AS (${groupD1ExpectedRows(rows, names)})
    SELECT CASE WHEN (SELECT COUNT(*) FROM actual) = (SELECT COUNT(*) FROM expected)
      AND NOT EXISTS (SELECT ${columns}, COUNT(*) FROM actual GROUP BY ${columns}
        EXCEPT SELECT ${columns}, COUNT(*) FROM expected GROUP BY ${columns})
    THEN 1 ELSE json_extract('field-group snapshot drift', '$') END AS ok`
}

async function assertD1GroupRevision(reader: FieldsLifecycleReader, row: FinalGroupRow | null): Promise<void> {
  if (!row) return
  const [revision] = await lifecycleExecute(reader, sql`SELECT canonical_hash AS "canonicalHash", definition
    FROM field_definition_versions WHERE group_key = ${row.key} AND revision = ${Number(row.currentRevision)}`)
  if (revision?.canonicalHash !== row.canonicalHash || revision.definition !== row.definition) {
    throw new FieldsLifecycleError('integrity', 'current field group revision is unavailable')
  }
}

function noForeignGroupChildren(groupKey: string) {
  return sql`NOT EXISTS (SELECT 1 FROM field_value_nodes parent JOIN field_value_nodes child ON child.parent_node_id = parent.node_id
    WHERE parent.group_key = ${groupKey} AND (child.group_key <> parent.group_key OR child.entity_type <> parent.entity_type
      OR child.entity_id <> parent.entity_id))`
}

async function assertD1GroupMigrationCorpus(reader: FieldsLifecycleReader, groupKey: string) {
  const hidden = sql`host_session_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM fields_import_journal j
    WHERE j.host_session_id = candidate.host_session_id AND j.state = 'published')`
  const pin = `group:${groupKey}`
  const references = (document: SQL, versions: SQL) => sql`(EXISTS (SELECT 1 FROM json_tree(${document}) n
    WHERE n.key = 'groupKey' AND n.atom = ${groupKey}) OR EXISTS (SELECT 1 FROM json_each(${versions}) p WHERE p.key = ${pin}))`
  const hiddenRows = (table: string, scope: SQL) => sql`NOT EXISTS (SELECT 1 FROM ${sql.identifier(table)} candidate WHERE ${hidden} AND ${scope})`
  const [state] = await lifecycleExecute(reader, sql`SELECT ${noForeignGroupChildren(groupKey)} AND
    ${hiddenRows('field_value_nodes', sql`group_key = ${groupKey}`)} AND
    ${hiddenRows('field_group_definitions', sql`key = ${groupKey}`)} AND
    ${hiddenRows('field_definition_versions', sql`group_key = ${groupKey}`)} AND
    ${hiddenRows('field_block_documents', references(sql`document`, sql`definition_versions`))} AND
    ${hiddenRows('field_reusable_blocks', references(sql`document`, sql`definition_versions`))} AND
    ${hiddenRows('fields_import_staging', sql`(
      (section = 'definitions' AND (json_extract(payload, '$.after.groupKey') = ${groupKey}
        OR json_extract(payload, '$.after.definition.key') = ${groupKey})) OR
      (section IN ('entities','options','revisions') AND EXISTS (SELECT 1 FROM json_each(json_extract(payload, '$.after.values')) v WHERE v.key = ${groupKey})) OR
      (section = 'blockDocuments' AND ${references(sql`json_extract(payload, '$.after.document')`, sql`json_extract(payload, '$.after.definitionVersions')`)})
    )`)} AS safe`)
  if (!lifecycleBool(state?.safe)) throw new FieldsLifecycleError('corpus-drift', 'field-group migration has staged participants or foreign child nodes')
}

const maximumGroupBackupBytes = 900_000

async function projectCompleteGroupBackup(db: FieldsLifecycleReader, group: ResolvedFinalFieldGroup, corpus: GroupCorpus, context: FieldsContext) {
  const { projectFieldGroupBackup } = await import('./export.js')
  try {
    return await projectFieldGroupBackup(db, codeGroupDefinition(group), group.revision, corpus, context)
  } catch (error) {
    if (error instanceof FieldsLifecycleError) throw error
    throw new FieldsLifecycleError('backup-invalid', 'field group corpus cannot be backed up completely')
  }
}

async function exportGroupBackup(db: FieldsLifecycleReader, key: string, context: FieldsContext, d1: boolean) {
  const groupKey = normalizedGroupKey(key)
  await assertFieldsAuthorized(context, 'manageDefinitions', groupDefinitionRef(groupKey))
  const row = await finalGroupRow(db, groupKey)
  if (!row || row.origin === 'code') throw new FieldsLifecycleError('not-found', 'field group backup is unavailable')
  const corpus = await groupCorpus(db, groupKey, d1, true)
  await assertDefinitionMigration(context, corpus.entityTypes.length ? corpus.entityTypes : ['fields-definition'])
  if (d1) await assertD1GroupPurgeSafety(db, groupKey, corpus)
  else {
    const imported = [...new Set([...corpus.nodes, ...corpus.documents, ...corpus.revisions].flatMap(row =>
      typeof row.hostSessionId === 'string' ? [row.hostSessionId] : []))]
    if (imported.length) {
      const rows = await lifecycleExecute(db, sql`SELECT host_session_id FROM fields_import_journal WHERE state='published'
        AND host_session_id IN (${sql.join(imported.map(id => sql`${id}`), sql`, `)})`)
      if (rows.length !== imported.length) throw new FieldsLifecycleError('corpus-drift', 'field group backup has unpublished import data')
    }
  }
  const payload = await projectCompleteGroupBackup(db, resolvedFinalGroup(row), corpus, context)
  if (d1 && groupD1Encoder.encode(JSON.stringify(payload)).byteLength > maximumGroupBackupBytes) {
    throw new FieldsLifecycleError('capability-unavailable', 'field group backup exceeds D1 capacity')
  }
  return payload
}

/** Project a complete Field group backup within the adopter's PostgreSQL snapshot. */
export function exportFieldGroupBackup(db: FieldsLifecycleReader, key: string, context: FieldsContext): Promise<FieldsBackupPayload> {
  return exportGroupBackup(db, key, context, false)
}

/** Project a complete Field group backup for a host-verified native D1 read snapshot. */
export function exportFieldGroupBackupD1(db: Pick<D1Client, 'execute'>, key: string, context: FieldsContext): Promise<FieldsBackupPayload> {
  return exportGroupBackup(db, key, context, true)
}

function groupPurgeTargets(corpus: GroupCorpus) {
  return {
    history: JSON.stringify(corpus.revisions.map(row => row.id)),
    current: JSON.stringify(corpus.documents.filter(row => row.section === 'current').map(row => [row.entityType, row.entityId])),
    reusable: JSON.stringify(corpus.documents.filter(row => row.section === 'reusable').map(row => row.identity)),
  }
}

function backupIds(data: string) { return sql`(SELECT value FROM json_each(${data}))` }
function backupRefs(data: string) {
  return sql`(SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(${data}))`
}

async function assertD1GroupPurgeSafety(db: FieldsLifecycleReader, key: string, corpus: GroupCorpus) {
  await assertD1GroupMigrationCorpus(db, key)
  const target = groupPurgeTargets(corpus)
  const references = (document: SQL) => sql`EXISTS (SELECT 1 FROM json_tree(${document}) j
    WHERE j.key='reusableId' AND j.atom IN ${backupIds(target.reusable)})`
  const [state] = await lifecycleExecute(db, sql`SELECT
    NOT EXISTS (SELECT 1 FROM field_revisions r WHERE r.id IN ${backupIds(target.history)} AND r.host_session_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM fields_import_journal j WHERE j.host_session_id=r.host_session_id AND j.state='published')) AND
    NOT EXISTS (SELECT 1 FROM field_block_documents b WHERE (b.entity_type,b.entity_id) NOT IN ${backupRefs(target.current)} AND ${references(sql`b.document`)}) AND
    NOT EXISTS (SELECT 1 FROM field_reusable_blocks b WHERE b.id NOT IN ${backupIds(target.reusable)} AND ${references(sql`b.document`)}) AND
    NOT EXISTS (SELECT 1 FROM field_revisions r WHERE r.id NOT IN ${backupIds(target.history)} AND ${references(sql`r.block_document`)}) AS safe`)
  if (!lifecycleBool(state?.safe)) throw new FieldsLifecycleError('corpus-drift', 'field group purge has staged history or external reusable references')
}

async function prepareFieldGroupPurge(db: Pick<D1Client, 'prepare'>, reader: FieldsLifecycleReader, plan: NewFieldGroupChange,
  strategy: FieldGroupPurgeStrategy, impactToken: string, operationId: string, context: FieldsContext,
  deps: D1FieldGroupChangeDependencies['purgeEffects']) {
  if (!deps) throw new FieldsLifecycleError('backup-invalid', 'field group purge requires prepared backup evidence')
  const { groupKey, current, corpus, migration, authorized } = plan
  await assertD1GroupPurgeSafety(reader, groupKey, corpus)
  const payload = await projectCompleteGroupBackup(reader, current, corpus, context)
  const byteCount = groupD1Encoder.encode(JSON.stringify(payload)).byteLength
  if (byteCount > maximumGroupBackupBytes) throw new FieldsLifecycleError('capability-unavailable', 'field group backup exceeds D1 capacity')
  const restorativeWrites = await groupRestoreDataD1(reader, payload, context, authorized.principal.id)
  for (const write of restorativeWrites) assertGroupD1StatementBounds(write)
  const scope = { definitionKind: 'group' as const, definitionKey: groupKey, strategy: freezeStorage(strategy, 'strategy'),
    authorizationPolicyVersion: migration.policyVersion, corpusVersion: corpus.version, corpusHash: corpus.hash,
    previewToken: impactToken, affectedCounts: corpus.counts }
  const verification = { groupKey, backupId: strategy.backupId, expectedScopeHash: await fieldsRequestHash(scope),
    corpusVersion: corpus.version, corpusHash: corpus.hash, counts: corpus.counts, payload }
  const prepared = await deps.prepareBackup(db, verification)
  const backup = verifyFieldsBackupManifest(verification, prepared?.manifest)
  if (backup.byteCount !== byteCount || !Array.isArray(prepared.items) || prepared.items.length === 0) {
    throw new FieldsLifecycleError('backup-invalid', 'field group backup bytes or witness are incomplete')
  }
  const event = Object.freeze({ ...scope, operationId, principalId: authorized.principal.id, backup })
  const [audit, outbox] = await Promise.all([deps.prepareAudit(db, event), deps.prepareOutbox(db, event)])
  if (!Array.isArray(audit) || !audit.length || !Array.isArray(outbox) || !outbox.length) {
    throw new FieldsLifecycleError('capability-unavailable', 'field group purge requires prepared audit and outbox')
  }
  const target = groupPurgeTargets(corpus)
  return [...prepared.items,
    db.prepare(sql`DELETE FROM field_value_nodes WHERE group_key=${groupKey}`),
    db.prepare(sql`DELETE FROM field_revisions WHERE id IN ${backupIds(target.history)}`),
    db.prepare(sql`DELETE FROM field_block_documents WHERE (entity_type,entity_id) IN ${backupRefs(target.current)}`),
    db.prepare(sql`DELETE FROM field_reusable_blocks WHERE id IN ${backupIds(target.reusable)}`), ...audit, ...outbox]
}

function groupMigrationWritesD1(groupKey: string, changes: Awaited<ReturnType<typeof planGroupValueMigration>>): readonly SQL[] {
  const now = new Date().toISOString()
  const rows = changes.rows.map(row => {
    const values = groupMigrationNodeValues(row, now)
    return Object.fromEntries(groupMigrationNodeColumns.map((name, index) => [name, values[index]]))
  })
  return [
    ...(changes.beforeEntities.length > 0 ? [sql`DELETE FROM field_value_nodes WHERE group_key = ${groupKey}`] : []),
    ...(rows.length > 0 ? [groupMigrationNodeInsert(groupD1ExpectedRows(rows, groupMigrationNodeColumns))] : []),
    ...changes.documents,
  ]
}

/** Prepare an authorized field-group change for one host-owned D1 batch. */
export async function prepareApplyFieldGroupChangeD1(
  db: GroupD1Db,
  impactToken: string,
  strategy: D1FieldGroupChangeStrategy,
  operationId: string,
  context: FieldsContext,
  dependencies: D1FieldGroupChangeDependencies,
): Promise<D1PreparedContribution<ResolvedFinalFieldGroup | null>> {
  assertD1FieldGroupChangeStrategy(strategy)
  if (typeof operationId !== 'string' || !operationId.trim() || operationId.length > 256) {
    throw new FieldsLifecycleError('validation', 'operationId is required', 'operationId')
  }
  if (typeof dependencies?.prepareAuthority !== 'function') {
    throw new FieldsLifecycleError('capability-unavailable', 'D1 field-group edit requires prepared host authority')
  }
  const preparation: GroupD1Db = Object.freeze({
    execute: db.execute.bind(db),
    prepare<Row>(statement: SQLWrapper): D1BatchItem<Row> {
      assertGroupD1StatementBounds(statement)
      return db.prepare<Row>(statement)
    },
  })
  const guards: D1BatchItem[] = []
  const observations = new Map<string, readonly Record<string, unknown>[]>()
  const reader: Pick<D1Client, 'execute'> = {
    async execute<Row extends Record<string, unknown>>(statement: SQLWrapper): Promise<readonly Row[]> {
      const query = groupD1Dialect.sqlToQuery(statement.getSQL())
      const identity = JSON.stringify([query.sql, query.params])
      const observed = observations.get(identity)
      if (observed) return observed as readonly Row[]
      if ((strategy.kind === 'migrateValues' || strategy.kind === 'purgeValues') && guards.length >= 24) {
        throw new FieldsLifecycleError('capability-unavailable', 'field group change exceeds the D1 query limit')
      }
      const rows = await db.execute<Row>(statement)
      guards.push(preparation.prepare(exactGroupRows(statement, rows)))
      observations.set(identity, rows)
      return rows
    },
  }
  let authority: readonly D1BatchItem[] = []
  const plan = await planFieldGroupChange(reader, impactToken, strategy, operationId, context, dependencies, async key => {
    authority = await dependencies.prepareAuthority(preparation, key)
    if (!Array.isArray(authority) || authority.length === 0 || authority.length > 50) {
      throw new FieldsLifecycleError('capability-unavailable', 'D1 field-group edit requires bounded host authority')
    }
  })
  await assertD1GroupRevision(reader, plan.row)
  let changes: readonly SQL[] = [], effects: readonly D1BatchItem[] = []
  if (!plan.replay && plan.strategy.kind === 'migrateValues') {
    const event = groupMigrationEvent(plan, operationId)
    if (event) {
      if (!dependencies.migrationEffects) throw new FieldsLifecycleError('capability-unavailable', 'field value drops require prepared audit and outbox')
      const prepare = Object.freeze({ prepare: preparation.prepare })
      const [audit, outbox] = await Promise.all([dependencies.migrationEffects.prepareAudit(prepare, event),
        dependencies.migrationEffects.prepareOutbox(prepare, event)])
      if (!Array.isArray(audit) || !audit.length || !Array.isArray(outbox) || !outbox.length) {
        throw new FieldsLifecycleError('capability-unavailable', 'field value drops require prepared audit and outbox')
      }
      effects = [...audit, ...outbox]
    }
    await assertD1GroupMigrationCorpus(reader, plan.groupKey)
    changes = groupMigrationWritesD1(plan.groupKey, await planGroupValueMigration(reader, plan.current, plan.next, plan.nextRevision,
      plan.corpus, plan.strategy, plan.incompatibilities, context))
  }
  if (!plan.replay && plan.strategy.kind === 'purgeValues') {
    effects = await prepareFieldGroupPurge(Object.freeze({ prepare: preparation.prepare }), reader, plan, plan.strategy,
      impactToken, operationId, context, dependencies.purgeEffects)
  }
  const [first, ...remaining] = guards
  if (!first) throw new FieldsLifecycleError('integrity', 'field-group edit evidence is unavailable')
  const items: [D1BatchItem, ...D1BatchItem[]] = [first, ...authority, ...remaining]
  if (!plan.replay) {
    const revision = groupChangeRevisionWrite(plan)
    if (revision) items.push(preparation.prepare(revision))
    for (const write of changes) items.push(preparation.prepare(write))
    items.push(...effects)
    items.push(preparation.prepare(groupChangeCurrentWrite(plan)), preparation.prepare(d1AssertPreviousChanges()),
      preparation.prepare(fieldsReceiptWrite(groupChangeReceipt(operationId, plan))))
  }
  if (items.length + (strategy.kind === 'migrateValues' || strategy.kind === 'purgeValues' ? guards.length : 0) > 50) {
    throw new FieldsLifecycleError('validation', 'field-group edit exceeds the D1 query limit', 'd1Statements')
  }
  return Object.freeze({ items: Object.freeze(items), result: plan.result })
}

export interface CodeFieldsRegistrySnapshot {
  readonly version: string
  readonly canonicalHash: string
  readonly groups: readonly CodeFinalFieldGroup[]
  readonly optionsPages: readonly CodeOptionsPage[]
  readonly blocks: readonly CodeFieldBlock[]
}
export interface FieldsCodeReconciliationPlan {
  readonly token: string
  readonly fromVersion: string
  readonly nextCanonicalHash: string
  readonly groupImpacts: readonly FieldDefinitionImpact[]
  readonly optionsImpacts: readonly OptionsPageImpact[]
  readonly blockImpacts: readonly FieldBlockDefinitionImpact[]
}
interface ReconciliationImpactMeta {
  readonly kind: 'group'|'optionsPage'|'block'
  readonly key: string
  readonly expectedVersion: number
  readonly policyVersion: string
  readonly corpusVersion: string
  readonly corpusHash: string
  readonly counts: Readonly<Record<string,number>>
  readonly incompatibilities: readonly string[]
  readonly entityTypes: readonly string[]
}
interface StoredFieldsCodePlan {
  readonly kind: 'fields-code-reconciliation'
  readonly fromVersion: string
  readonly nextCanonicalHash: string
  readonly next: FieldStorageValue
  readonly groupStrategies: FieldStorageValue
  readonly optionsStrategies: FieldStorageValue
  readonly blockStrategies: FieldStorageValue
  readonly impacts: readonly FieldStorageValue[]
  readonly authorityTypes: readonly string[]
}
async function normalizeCodeSnapshot(input:CodeFieldsRegistrySnapshot):Promise<CodeFieldsRegistrySnapshot>{
  if(typeof input.version!=='string'||input.version.length===0||input.version.length>256)throw new FieldsLifecycleError('validation','code registry version must be bounded','version')
  const groups:CodeFinalFieldGroup[]=[],groupKeys=new Set<string>()
  for(const raw of input.groups){const group=defineFinalFieldGroup(raw);if(groupKeys.has(group.key))throw new FieldsLifecycleError('validation','duplicate code field-group key',group.key);groupKeys.add(group.key);groups.push(group)}
  const optionsModule=await import('./options.js'),optionsPages:CodeOptionsPage[]=[],optionKeys=new Set<string>()
  for(const raw of input.optionsPages){const page=optionsModule.defineOptionsPage(raw);if(optionKeys.has(page.key))throw new FieldsLifecycleError('validation','duplicate code options-page key',page.key);optionKeys.add(page.key);optionsPages.push(page)}
  const blocksModule=await import('./blocks.js'),blocks:CodeFieldBlock[]=[],blockKeys=new Set<string>()
  for(const raw of input.blocks){const block=blocksModule.defineFieldBlock(raw);if(blockKeys.has(block.key))throw new FieldsLifecycleError('validation','duplicate code block key',block.key);blockKeys.add(block.key);blocks.push(block)}
  const normalized=Object.freeze({version:input.version,canonicalHash:'',groups:Object.freeze(groups.sort((a,b)=>a.key.localeCompare(b.key))),optionsPages:Object.freeze(optionsPages.sort((a,b)=>a.key.localeCompare(b.key))),blocks:Object.freeze(blocks.sort((a,b)=>a.key.localeCompare(b.key)))})
  const canonicalHash=await fieldsRequestHash({version:normalized.version,groups:normalized.groups,optionsPages:normalized.optionsPages,blocks:normalized.blocks})
  if(input.canonicalHash!==canonicalHash)throw new FieldsLifecycleError('validation','code registry canonicalHash does not match normalized bytes','canonicalHash')
  return Object.freeze({...normalized,canonicalHash})
}
async function currentFieldsCodeRegistryVersion(db:FieldsLifecycleReader):Promise<string>{
  const groups=(await finalGroupRows(db)).filter(row=>row.origin==='code').map(row=>({key:row.key,version:Number(row.version),revision:Number(row.currentRevision),hash:row.canonicalHash,active:lifecycleBool(row.active)}))
  const options=await lifecycleExecute<Record<string,unknown>>(db,sql`SELECT key,version,current_revision AS revision,canonical_hash AS hash,active FROM field_options_definitions WHERE origin='code' ORDER BY key`)
  const blocks=await lifecycleExecute<Record<string,unknown>>(db,sql`SELECT key,version,current_revision AS revision,canonical_hash AS hash,active FROM field_block_definitions WHERE origin='code' ORDER BY key`)
  return fieldsRequestHash({groups,options,blocks})
}
function strategyMapStorage(value:unknown):FieldStorageValue{return freezeStorage(value,'strategies')}
function impactMetaStorage(value:ReconciliationImpactMeta):FieldStorageValue{return freezeStorage(value,'impact')}
function codePlanEncode(plan:StoredFieldsCodePlan):Promise<string>{const bytes=new TextEncoder().encode(JSON.stringify(plan));if(bytes.byteLength>1024*1024)throw new FieldsLifecycleError('validation','code reconciliation plan exceeds token limit');const hex=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');return fieldsRequestHash(plan).then(hash=>`${hex}.${hash}`)}
async function codePlanDecode(token:string):Promise<StoredFieldsCodePlan>{const match=/^([a-f0-9]+)\.([a-f0-9]{64})$/i.exec(token);if(!match||match[1]!.length%2||match[1]!.length>2*1024*1024)throw new FieldsLifecycleError('validation','code reconciliation token is invalid');let value:unknown;try{value=JSON.parse(new TextDecoder().decode(new Uint8Array(match[1]!.match(/../g)!.map(pair=>Number.parseInt(pair,16))))) as unknown}catch{throw new FieldsLifecycleError('validation','code reconciliation token is invalid')}if(typeof value!=='object'||value===null||Array.isArray(value)||await fieldsRequestHash(value)!==match[2]!.toLowerCase())throw new FieldsLifecycleError('validation','code reconciliation token integrity check failed');const plan=value as StoredFieldsCodePlan;if(plan.kind!=='fields-code-reconciliation')throw new FieldsLifecycleError('validation','code reconciliation token has wrong kind');return plan}

function numericCounts(value: Readonly<Record<string, number>>): number {
  return Object.values(value).reduce((sum, count) => sum + count, 0)
}
function metaPublicGroup(meta: ReconciliationImpactMeta, token: string): FieldDefinitionImpact {
  return Object.freeze({
    token,
    groupKey: meta.key,
    expectedVersion: meta.expectedVersion,
    authorizationPolicyVersion: meta.policyVersion,
    valueCorpusVersion: meta.corpusVersion,
    valueCorpusHash: meta.corpusHash,
    affectedCounts: meta.counts,
    incompatibilities: meta.incompatibilities,
  })
}
function metaPublicOptions(meta: ReconciliationImpactMeta, token: string): OptionsPageImpact {
  return Object.freeze({
    token,
    pageKey: meta.key,
    expectedVersion: meta.expectedVersion,
    authorizationPolicyVersion: meta.policyVersion,
    valueCorpusVersion: meta.corpusVersion,
    valueCorpusHash: meta.corpusHash,
    affectedCounts: meta.counts,
  })
}
function metaPublicBlock(meta: ReconciliationImpactMeta, token: string): FieldBlockDefinitionImpact {
  return Object.freeze({
    token,
    blockKey: meta.key,
    expectedVersion: meta.expectedVersion,
    authorizationPolicyVersion: meta.policyVersion,
    documentCorpusVersion: meta.corpusVersion,
    documentCorpusHash: meta.corpusHash,
    affectedDocuments: meta.counts.documents ?? 0,
    affectedDefinitionVersions: meta.counts.definitionVersions ?? 0,
    incompatibilities: meta.incompatibilities,
  })
}
async function reconciliationImpactToken(meta: ReconciliationImpactMeta, strategy: unknown, nextDefinition: unknown): Promise<string> {
  return fieldsRequestHash({ kind: 'fields-code-definition-impact', meta, strategy, nextDefinition })
}

export async function previewFieldsCodeReconciliation(
  db: FieldsLifecycleReader,
  context: FieldsContext,
  input: {
    expectedCurrentVersion: string
    next: CodeFieldsRegistrySnapshot
    groupStrategies: Readonly<Record<string, FieldGroupChangeStrategy>>
    optionsStrategies: Readonly<Record<string, OptionsPageDeactivateStrategy>>
    blockStrategies: Readonly<Record<string, FieldBlockChangeStrategy>>
  },
): Promise<FieldsCodeReconciliationPlan> {
  await assertFieldsAuthorized(context, 'manageDefinitions', { entityType: 'fields-definition', entityId: '*' })
  const fromVersion = await currentFieldsCodeRegistryVersion(db)
  if (input.expectedCurrentVersion !== fromVersion) throw new FieldsLifecycleError('stale-version', 'code fields registry version changed')
  const next = await normalizeCodeSnapshot(input.next)
  const nextGroups = new Map(next.groups.map((group) => [group.key, group]))
  const nextOptions = new Map(next.optionsPages.map((page) => [page.key, page]))
  const nextBlocks = new Map(next.blocks.map((block) => [block.key, block]))
  const currentGroups = await finalGroupRows(db)
  const optionsModule = await import('./options.js')
  const blocksModule = await import('./blocks.js')
  const currentOptions = await optionsModule.__optionsLifecycleInternals.readOptionRows(db)
  const currentBlocks = await blocksModule.__fieldBlockLifecycleInternals.readCurrentRows(db)

  // Validate the complete effective next dependency graph, not only changed keys.
  const effectiveGroups = new Set<string>()
  for (const row of currentGroups) if (lifecycleBool(row.active) && row.origin !== 'code' && !nextGroups.has(row.key)) effectiveGroups.add(row.key)
  for (const group of next.groups) {
    if (group.active !== true) throw new FieldsLifecycleError('validation', 'code field groups must be active', group.key)
    effectiveGroups.add(group.key)
  }
  for (const block of next.blocks) for (const groupKey of block.fieldGroupKeys) {
    if (!effectiveGroups.has(groupKey)) throw new FieldsLifecycleError('validation', 'code block references missing effective field group', `${block.key}:${groupKey}`)
  }
  const effectiveOptionRows = currentOptions.filter((row) => row.origin !== 'code' && !nextOptions.has(row.key))
  optionsModule.__optionsLifecycleInternals.mergePages(effectiveOptionRows, next.optionsPages)
  const effectiveBlockRows = currentBlocks.filter((row) => row.origin !== 'code' && !nextBlocks.has(row.key))
  const mergedBlocks = blocksModule.__fieldBlockLifecycleInternals.mergeCurrent(effectiveBlockRows, next.blocks)
  blocksModule.__fieldBlockLifecycleInternals.validateDefinitionGraph(mergedBlocks.blocks)

  const groupImpacts: FieldDefinitionImpact[] = []
  const optionsImpacts: OptionsPageImpact[] = []
  const blockImpacts: FieldBlockDefinitionImpact[] = []
  const metas: ReconciliationImpactMeta[] = []
  const authorityTypes = new Set<string>()

  for (const row of currentGroups) {
    const nextDefinition = nextGroups.get(row.key)
    const removing = row.origin === 'code' && nextDefinition === undefined
    const nextHash = nextDefinition ? await canonicalFieldGroupHash(codeGroupDefinition(nextDefinition)) : undefined
    const changing = nextDefinition !== undefined && (row.origin !== 'code' || row.canonicalHash !== nextHash || !lifecycleBool(row.active))
    if (!removing && !changing) continue
    const current = resolvedFinalGroup(row)
    const proposed = nextDefinition ? codeGroupDefinition(nextDefinition) : parseFieldGroupDefinition({ ...codeGroupDefinition(current), active: false })
    const corpus = await groupCorpus(db, row.key)
    const migration = await assertDefinitionMigration(context, corpus.entityTypes.length ? corpus.entityTypes : ['fields-definition'])
    for (const type of corpus.entityTypes) authorityTypes.add(type)
    const incompatibilities = await groupIncompatibilities(current, proposed, corpus)
    const strategy = normalizeGroupStrategy(input.groupStrategies[row.key] ?? { kind: 'reject' })
    await assertGroupMigrationDrop(context, row.key, strategy)
    if (incompatibilities.length > 0 && input.groupStrategies[row.key] === undefined) {
      throw new FieldsLifecycleError('validation', `code field group ${row.key} requires an explicit migration strategy`)
    }
    if (strategy.kind === 'reject' && incompatibilities.length > 0) {
      // Preview is allowed to return the incompatibilities; apply will reject until strategy changes.
    }
    const meta: ReconciliationImpactMeta = Object.freeze({ kind: 'group', key: row.key, expectedVersion: Number(row.version), policyVersion: migration.policyVersion, corpusVersion: corpus.version, corpusHash: corpus.hash, counts: corpus.counts, incompatibilities, entityTypes: corpus.entityTypes })
    metas.push(meta)
    groupImpacts.push(metaPublicGroup(meta, await reconciliationImpactToken(meta, strategy, proposed)))
  }

  for (const row of currentOptions) {
    const nextDefinition = nextOptions.get(row.key)
    const removing = row.origin === 'code' && nextDefinition === undefined
    const normalizedNext = nextDefinition ? optionsModule.__optionsLifecycleInternals.normalizeOptionsPage(nextDefinition) : null
    const nextHash = normalizedNext ? await fieldsRequestHash(normalizedNext) : undefined
    const changing = normalizedNext !== null && (row.origin !== 'code' || row.canonicalHash !== nextHash || !lifecycleBool(row.active))
    if (!removing && !changing) continue
    const corpus = await optionsModule.__optionsLifecycleInternals.optionsCorpus(db, row.key)
    const migration = await assertDefinitionMigration(context, ['options'])
    authorityTypes.add('options')
    const strategy = input.optionsStrategies[row.key] ?? { kind: 'retain' as const }
    if (strategy.kind !== 'retain' && strategy.kind !== 'purge') throw new FieldsLifecycleError('validation', 'unknown options reconciliation strategy', row.key)
    if (removing && numericCounts(corpus.counts) > 0 && input.optionsStrategies[row.key] === undefined) {
      throw new FieldsLifecycleError('validation', `code options page ${row.key} requires an explicit deactivation strategy`)
    }
    const incompatibilities = Object.freeze(removing && numericCounts(corpus.counts) > 0 ? ['options-page-in-use'] : [] as string[])
    const meta: ReconciliationImpactMeta = Object.freeze({ kind: 'optionsPage', key: row.key, expectedVersion: Number(row.version), policyVersion: migration.policyVersion, corpusVersion: corpus.version, corpusHash: corpus.hash, counts: corpus.counts, incompatibilities, entityTypes: Object.freeze(['options']) })
    metas.push(meta)
    optionsImpacts.push(metaPublicOptions(meta, await reconciliationImpactToken(meta, strategy, normalizedNext)))
  }

  for (const row of currentBlocks) {
    const nextDefinition = nextBlocks.get(row.key)
    const removing = row.origin === 'code' && nextDefinition === undefined
    const normalizedNext = nextDefinition ? blocksModule.__fieldBlockLifecycleInternals.normalizeDefinition(nextDefinition) : null
    const nextHash = normalizedNext ? await fieldsRequestHash(normalizedNext) : undefined
    const changing = normalizedNext !== null && (row.origin !== 'code' || row.canonicalHash !== nextHash || !lifecycleBool(row.active))
    if (!removing && !changing) continue
    const current = blocksModule.__fieldBlockLifecycleInternals.readCurrentBlock ? await blocksModule.__fieldBlockLifecycleInternals.readCurrentBlock(db, row.key) : null
    if (!current) throw new FieldsLifecycleError('integrity', 'current block disappeared during reconciliation preview')
    const corpus = await blocksModule.__fieldBlockLifecycleInternals.blockCorpus(db, row.key)
    const migration = await assertDefinitionMigration(context, corpus.entityTypes.length ? corpus.entityTypes : ['fields-definition'])
    for (const type of corpus.entityTypes) authorityTypes.add(type)
    const strategy = input.blockStrategies[row.key] ?? { kind: 'reject' as const }
    const replacement = strategy.kind === 'mapDefinition' ? await blocksModule.__fieldBlockLifecycleInternals.readCurrentBlock(db, strategy.replacementKey) : null
    const incompatibilities = [...blocksModule.__fieldBlockLifecycleInternals.blockChangeIncompatibilities(current.block, normalizedNext, corpus, strategy, removing, false, replacement?.block)]
    if (incompatibilities.length > 0 && input.blockStrategies[row.key] === undefined) {
      throw new FieldsLifecycleError('validation', `code block ${row.key} requires an explicit change strategy`)
    }
    const counts = Object.freeze({ documents: corpus.entries.length, definitionVersions: corpus.affectedDefinitionVersions })
    const meta: ReconciliationImpactMeta = Object.freeze({ kind: 'block', key: row.key, expectedVersion: Number(row.version), policyVersion: migration.policyVersion, corpusVersion: corpus.version, corpusHash: corpus.hash, counts, incompatibilities: Object.freeze([...new Set(incompatibilities)].sort()), entityTypes: corpus.entityTypes })
    metas.push(meta)
    blockImpacts.push(metaPublicBlock(meta, await reconciliationImpactToken(meta, strategy, normalizedNext)))
  }

  const plan: StoredFieldsCodePlan = Object.freeze({
    kind: 'fields-code-reconciliation',
    fromVersion,
    nextCanonicalHash: next.canonicalHash,
    next: freezeStorage(next, 'next'),
    groupStrategies: strategyMapStorage(input.groupStrategies),
    optionsStrategies: strategyMapStorage(input.optionsStrategies),
    blockStrategies: strategyMapStorage(input.blockStrategies),
    impacts: Object.freeze(metas.map(impactMetaStorage)),
    authorityTypes: Object.freeze([...authorityTypes].sort()),
  })
  return Object.freeze({ token: await codePlanEncode(plan), fromVersion, nextCanonicalHash: next.canonicalHash, groupImpacts: Object.freeze(groupImpacts), optionsImpacts: Object.freeze(optionsImpacts), blockImpacts: Object.freeze(blockImpacts) })
}

function parseImpactMeta(value: unknown): ReconciliationImpactMeta {
  const record = lifecycleRecord(value, 'reconciliation impact')
  if (record.kind !== 'group' && record.kind !== 'optionsPage' && record.kind !== 'block') throw new FieldsLifecycleError('integrity', 'reconciliation impact kind is invalid')
  const key = typeof record.key === 'string' ? record.key : ''
  const expectedVersion = Number(record.expectedVersion)
  const policyVersion = typeof record.policyVersion === 'string' ? record.policyVersion : ''
  const corpusVersion = typeof record.corpusVersion === 'string' ? record.corpusVersion : ''
  const corpusHash = typeof record.corpusHash === 'string' ? record.corpusHash : ''
  if (!key || key.length > 256 || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1 || !policyVersion || !corpusVersion || !corpusHash) throw new FieldsLifecycleError('integrity', 'reconciliation impact identity is malformed')
  const countsRecord = lifecycleRecord(record.counts, 'reconciliation impact counts'), counts: Record<string, number> = {}
  for (const [name, raw] of Object.entries(countsRecord)) { const number = Number(raw); if (!Number.isSafeInteger(number) || number < 0) throw new FieldsLifecycleError('integrity', 'reconciliation impact count is invalid'); counts[name] = number }
  if (!Array.isArray(record.incompatibilities) || !record.incompatibilities.every((item) => typeof item === 'string')) throw new FieldsLifecycleError('integrity', 'reconciliation incompatibilities are malformed')
  if (!Array.isArray(record.entityTypes) || !record.entityTypes.every((item) => typeof item === 'string' && item.length > 0 && item.length <= 256)) throw new FieldsLifecycleError('integrity', 'reconciliation entity types are malformed')
  return Object.freeze({ kind: record.kind, key, expectedVersion, policyVersion, corpusVersion, corpusHash, counts: Object.freeze(counts), incompatibilities: Object.freeze([...record.incompatibilities] as string[]), entityTypes: Object.freeze([...record.entityTypes] as string[]) })
}

interface VerifiedGroupImpact {
  readonly meta: ReconciliationImpactMeta
  readonly row: FinalGroupRow
  readonly current: ResolvedFinalFieldGroup
  readonly next: FieldGroup | null
  readonly strategy: FieldGroupChangeStrategy
  readonly corpus: GroupCorpus
  readonly impactToken: string
  readonly backup?: FieldsBackupManifest
}
interface VerifiedOptionsImpact {
  readonly meta: ReconciliationImpactMeta
  readonly row: Record<string, unknown>
  readonly next: CodeOptionsPage | null
  readonly strategy: OptionsPageDeactivateStrategy
  readonly corpus: { readonly version: string; readonly hash: string; readonly counts: Readonly<Record<string, number>> }
  readonly impactToken: string
  readonly backup?: FieldsBackupManifest
}
interface VerifiedBlockImpact {
  readonly meta: ReconciliationImpactMeta
  readonly current: Awaited<ReturnType<(typeof import('./blocks.js'))['__fieldBlockLifecycleInternals']['readCurrentBlock']>> extends infer T ? NonNullable<T> : never
  readonly next: CodeFieldBlock | null
  readonly strategy: FieldBlockChangeStrategy
  readonly corpus: Awaited<ReturnType<(typeof import('./blocks.js'))['__fieldBlockLifecycleInternals']['blockCorpus']>>
  readonly replacement: Awaited<ReturnType<(typeof import('./blocks.js'))['__fieldBlockLifecycleInternals']['readCurrentBlock']>>
  readonly impactToken: string
  readonly backup?: FieldsBackupManifest
}

function optionsStrategyAt(map: Readonly<Record<string, OptionsPageDeactivateStrategy>>, key: string): OptionsPageDeactivateStrategy {
  const strategy = map[key] ?? { kind: 'retain' as const }
  if (strategy.kind !== 'retain' && strategy.kind !== 'purge') throw new FieldsLifecycleError('validation', 'unknown options reconciliation strategy', key)
  if (strategy.kind === 'purge' && (!strategy.backupId || strategy.backupId.length > 512)) throw new FieldsLifecycleError('validation', 'options purge backupId is invalid', key)
  return Object.freeze({ ...strategy })
}
function blockStrategyAt(map: Readonly<Record<string, FieldBlockChangeStrategy>>, key: string): FieldBlockChangeStrategy {
  const strategy = map[key] ?? { kind: 'reject' as const }
  if (strategy.kind === 'reject' || strategy.kind === 'retainUnknown') return Object.freeze({ kind: strategy.kind })
  if (strategy.kind === 'mapDefinition') {
    if (!/^[a-z][a-z0-9_-]*$/.test(strategy.replacementKey)) throw new FieldsLifecycleError('validation', 'block replacement key is invalid', key)
    return Object.freeze({ kind: 'mapDefinition', replacementKey: strategy.replacementKey })
  }
  if (strategy.kind === 'purgeWithBackup') {
    if (!strategy.backupId || strategy.backupId.length > 512) throw new FieldsLifecycleError('validation', 'block purge backupId is invalid', key)
    return Object.freeze({ kind: 'purgeWithBackup', backupId: strategy.backupId })
  }
  throw new FieldsLifecycleError('validation', 'unknown block reconciliation strategy', key)
}

export async function applyFieldsCodeReconciliation(
  tx: FieldsTransaction,
  context: FieldsContext,
  input: {
    planToken: string
    operationId: string
    next: CodeFieldsRegistrySnapshot
    groupStrategies: Readonly<Record<string, FieldGroupChangeStrategy>>
    optionsStrategies: Readonly<Record<string, OptionsPageDeactivateStrategy>>
    blockStrategies: Readonly<Record<string, FieldBlockChangeStrategy>>
  },
  effects: FieldsDefinitionEffects,
  destructive?: FieldsDestructiveDependencies,
): Promise<CodeFieldsRegistrySnapshot> {
  assertActiveFieldsTransaction(tx)
  const authorized = await assertFieldsAuthorized(context, 'manageDefinitions', { entityType: 'fields-definition', entityId: '*' })
  const plan = await codePlanDecode(input.planToken)
  const next = await normalizeCodeSnapshot(input.next)
  if (next.canonicalHash !== plan.nextCanonicalHash || await fieldsRequestHash(freezeStorage(next, 'next')) !== await fieldsRequestHash(plan.next)) throw new FieldsLifecycleError('operation-conflict', 'next code registry differs from preview')
  if (await fieldsRequestHash(strategyMapStorage(input.groupStrategies)) !== await fieldsRequestHash(plan.groupStrategies)
    || await fieldsRequestHash(strategyMapStorage(input.optionsStrategies)) !== await fieldsRequestHash(plan.optionsStrategies)
    || await fieldsRequestHash(strategyMapStorage(input.blockStrategies)) !== await fieldsRequestHash(plan.blockStrategies)) {
    throw new FieldsLifecycleError('operation-conflict', 'code reconciliation strategies differ from preview')
  }
  const requestHash = await fieldsRequestHash({ planToken: input.planToken, nextCanonicalHash: next.canonicalHash, groupStrategies: input.groupStrategies, optionsStrategies: input.optionsStrategies, blockStrategies: input.blockStrategies })
  const replay = await readFieldsReceipt(tx, input.operationId)
  if (replay) {
    assertReceiptReplay(replay, { kind: 'fields:reconcile-code', context: authorized, requestHash })
    return next
  }
  if (await currentFieldsCodeRegistryVersion(tx) !== plan.fromVersion) throw new FieldsLifecycleError('corpus-drift', 'code fields registry changed since preview')

  const nextGroups = new Map(next.groups.map((group) => [group.key, group]))
  const nextOptions = new Map(next.optionsPages.map((page) => [page.key, page]))
  const nextBlocks = new Map(next.blocks.map((block) => [block.key, block]))
  const metas = plan.impacts.map(parseImpactMeta)
  const optionsModule = await import('./options.js')
  const blocksModule = await import('./blocks.js')
  const plannedAuthorityTypes = [...new Set(metas.flatMap((meta) => meta.entityTypes))].sort()
  if (JSON.stringify(plannedAuthorityTypes) !== JSON.stringify([...plan.authorityTypes].sort())) throw new FieldsLifecycleError('integrity', 'code reconciliation authority scope is inconsistent')

  const graphGroups = await finalGroupRows(tx)
  const effectiveGroups = new Set<string>()
  for (const row of graphGroups) if (lifecycleBool(row.active) && row.origin !== 'code' && !nextGroups.has(row.key)) effectiveGroups.add(row.key)
  for (const group of next.groups) effectiveGroups.add(group.key)
  for (const block of next.blocks) for (const groupKey of block.fieldGroupKeys) if (!effectiveGroups.has(groupKey)) throw new FieldsLifecycleError('corpus-drift', `effective field group ${groupKey} disappeared after preview`)
  const graphOptions = await optionsModule.__optionsLifecycleInternals.readOptionRows(tx)
  optionsModule.__optionsLifecycleInternals.mergePages(graphOptions.filter((row) => row.origin !== 'code' && !nextOptions.has(row.key)), next.optionsPages)
  const graphBlocks = await blocksModule.__fieldBlockLifecycleInternals.readCurrentRows(tx)
  const graphMergedBlocks = blocksModule.__fieldBlockLifecycleInternals.mergeCurrent(graphBlocks.filter((row) => row.origin !== 'code' && !nextBlocks.has(row.key)), next.blocks)
  blocksModule.__fieldBlockLifecycleInternals.validateDefinitionGraph(graphMergedBlocks.blocks)

  const verifiedGroups: VerifiedGroupImpact[] = []
  const verifiedOptions: VerifiedOptionsImpact[] = []
  const verifiedBlocks: VerifiedBlockImpact[] = []
  const corpusHashes: string[] = []
  const affectedCounts: Record<string, number> = {}

  for (const meta of metas) {
    const migration = await assertDefinitionMigration(context, meta.entityTypes.length ? meta.entityTypes : ['fields-definition'])
    if (migration.policyVersion !== meta.policyVersion) throw new FieldsLifecycleError('corpus-drift', `authorization policy changed for ${meta.kind}:${meta.key}`)
    corpusHashes.push(meta.corpusHash)
    for (const [metric, count] of Object.entries(meta.counts)) affectedCounts[`${meta.kind}:${meta.key}:${metric}`] = count
    if (meta.kind === 'group') {
      const row = await finalGroupRow(tx, meta.key)
      if (!row || Number(row.version) !== meta.expectedVersion) throw new FieldsLifecycleError('corpus-drift', `field group ${meta.key} changed since preview`)
      const current = resolvedFinalGroup(row), nextCode = nextGroups.get(meta.key), nextDefinition = nextCode ? codeGroupDefinition(nextCode) : null
      const proposed = nextDefinition ?? parseFieldGroupDefinition({ ...codeGroupDefinition(current), active: false })
      const corpus = await groupCorpus(tx, meta.key)
      if (corpus.version !== meta.corpusVersion || corpus.hash !== meta.corpusHash || !groupCountsEqual(corpus.counts, meta.counts) || JSON.stringify(corpus.entityTypes) !== JSON.stringify(meta.entityTypes)) throw new FieldsLifecycleError('corpus-drift', `field group ${meta.key} corpus changed since preview`)
      const incompatibilities = await groupIncompatibilities(current, proposed, corpus)
      if (JSON.stringify([...incompatibilities].sort()) !== JSON.stringify([...meta.incompatibilities].sort())) throw new FieldsLifecycleError('corpus-drift', `field group ${meta.key} compatibility changed since preview`)
      const strategy = normalizeGroupStrategy(input.groupStrategies[meta.key] ?? { kind: 'reject' })
      await assertGroupMigrationDrop(context, meta.key, strategy)
      if (strategy.kind === 'reject' && incompatibilities.length > 0) throw new FieldsLifecycleError('validation', `field group ${meta.key} has unresolved incompatibilities`)
      if (strategy.kind === 'migrateValues') ensureMappings(current, proposed, strategy, incompatibilities)
      const impactToken = await reconciliationImpactToken(meta, strategy, proposed)
      let backup: FieldsBackupManifest | undefined
      if (strategy.kind === 'purgeValues') {
        if (!destructive) throw new FieldsLifecycleError('backup-invalid', 'destructive dependencies are required')
        const scopeHash = await fieldsRequestHash({ definitionKind: 'group', definitionKey: meta.key, strategy, authorizationPolicyVersion: meta.policyVersion, corpusVersion: meta.corpusVersion, corpusHash: meta.corpusHash, previewToken: impactToken, affectedCounts: meta.counts })
        backup = await verifyFieldsBackup(tx, { backupId: strategy.backupId, expectedScopeHash: scopeHash, corpusVersion: meta.corpusVersion, corpusHash: meta.corpusHash, counts: meta.counts }, destructive.backups)
      }
      verifiedGroups.push(Object.freeze({ meta, row, current, next: nextDefinition, strategy, corpus, impactToken, ...(backup ? { backup } : {}) }))
    } else if (meta.kind === 'optionsPage') {
      const current = await optionsModule.__optionsLifecycleInternals.readDbPage(tx, meta.key)
      if (!current || current.page.version !== meta.expectedVersion) throw new FieldsLifecycleError('corpus-drift', `options page ${meta.key} changed since preview`)
      const corpus = await optionsModule.__optionsLifecycleInternals.optionsCorpus(tx, meta.key)
      if (corpus.version !== meta.corpusVersion || corpus.hash !== meta.corpusHash || !groupCountsEqual(corpus.counts, meta.counts)) throw new FieldsLifecycleError('corpus-drift', `options page ${meta.key} corpus changed since preview`)
      const nextCode = nextOptions.get(meta.key) ?? null
      const incompatibilities = Object.freeze(!nextCode && numericCounts(corpus.counts) > 0 ? ['options-page-in-use'] : [] as string[])
      if (JSON.stringify(incompatibilities) !== JSON.stringify(meta.incompatibilities)) throw new FieldsLifecycleError('corpus-drift', `options page ${meta.key} compatibility changed since preview`)
      const strategy = optionsStrategyAt(input.optionsStrategies, meta.key)
      const impactToken = await reconciliationImpactToken(meta, strategy, nextCode ? optionsModule.__optionsLifecycleInternals.normalizeOptionsPage(nextCode) : null)
      let backup: FieldsBackupManifest | undefined
      if (strategy.kind === 'purge') {
        if (!destructive) throw new FieldsLifecycleError('backup-invalid', 'destructive dependencies are required')
        const scopeHash = await fieldsRequestHash({ definitionKind: 'optionsPage', definitionKey: meta.key, strategy, authorizationPolicyVersion: meta.policyVersion, corpusVersion: meta.corpusVersion, corpusHash: meta.corpusHash, previewToken: impactToken, affectedCounts: meta.counts })
        backup = await verifyFieldsBackup(tx, { backupId: strategy.backupId, expectedScopeHash: scopeHash, corpusVersion: meta.corpusVersion, corpusHash: meta.corpusHash, counts: meta.counts }, destructive.backups)
      }
      verifiedOptions.push(Object.freeze({ meta, row: current.row, next: nextCode, strategy, corpus, impactToken, ...(backup ? { backup } : {}) }))
    } else {
      const current = await blocksModule.__fieldBlockLifecycleInternals.readCurrentBlock(tx, meta.key)
      if (!current || current.block.version !== meta.expectedVersion) throw new FieldsLifecycleError('corpus-drift', `block ${meta.key} changed since preview`)
      const corpus = await blocksModule.__fieldBlockLifecycleInternals.blockCorpus(tx, meta.key)
      if (corpus.version !== meta.corpusVersion || corpus.hash !== meta.corpusHash || (meta.counts.documents ?? 0) !== corpus.entries.length || (meta.counts.definitionVersions ?? 0) !== corpus.affectedDefinitionVersions || JSON.stringify(corpus.entityTypes) !== JSON.stringify(meta.entityTypes)) throw new FieldsLifecycleError('corpus-drift', `block ${meta.key} corpus changed since preview`)
      const nextCode = nextBlocks.get(meta.key) ?? null, strategy = blockStrategyAt(input.blockStrategies, meta.key)
      const replacement = strategy.kind === 'mapDefinition' ? await blocksModule.__fieldBlockLifecycleInternals.readCurrentBlock(tx, strategy.replacementKey) : null
      const nextDefinition = nextCode ? blocksModule.__fieldBlockLifecycleInternals.normalizeDefinition(nextCode) : null
      const incompatibilities = [...blocksModule.__fieldBlockLifecycleInternals.blockChangeIncompatibilities(current.block, nextDefinition, corpus, strategy, nextCode === null, false, replacement?.block)]
      if (strategy.kind === 'mapDefinition' && replacement) {
        if (JSON.stringify(replacement.block.parent ?? []) !== JSON.stringify(current.block.parent ?? [])) incompatibilities.push('replacement parent constraints differ from source')
        if (JSON.stringify(replacement.block.ancestor ?? []) !== JSON.stringify(current.block.ancestor ?? [])) incompatibilities.push('replacement ancestor constraints differ from source')
        if (replacement.block.supports?.innerBlocks !== current.block.supports?.innerBlocks) incompatibilities.push('replacement inner-block support differs from source')
      }
      const normalizedIncompatibilities = [...new Set(incompatibilities)].sort()
      if (JSON.stringify(normalizedIncompatibilities) !== JSON.stringify([...meta.incompatibilities].sort())) throw new FieldsLifecycleError('corpus-drift', `block ${meta.key} compatibility changed since preview`)
      if (normalizedIncompatibilities.length > 0) throw new FieldsLifecycleError('validation', `block ${meta.key} has unresolved incompatibilities: ${normalizedIncompatibilities.join('; ')}`)
      const impactToken = await reconciliationImpactToken(meta, strategy, nextDefinition)
      let backup: FieldsBackupManifest | undefined
      if (strategy.kind === 'purgeWithBackup') {
        if (!destructive) throw new FieldsLifecycleError('backup-invalid', 'destructive dependencies are required')
        const scopeHash = await fieldsRequestHash({ definitionKind: 'block', definitionKey: meta.key, strategy, authorizationPolicyVersion: meta.policyVersion, corpusVersion: meta.corpusVersion, corpusHash: meta.corpusHash, previewToken: impactToken, affectedCounts: meta.counts })
        backup = await verifyFieldsBackup(tx, { backupId: strategy.backupId, expectedScopeHash: scopeHash, corpusVersion: meta.corpusVersion, corpusHash: meta.corpusHash, counts: meta.counts }, destructive.backups)
      }
      verifiedBlocks.push(Object.freeze({ meta, current, next: nextCode, strategy, corpus, replacement, impactToken, ...(backup ? { backup } : {}) }))
    }
  }

  // All plan facts and destructive backups are verified above. Mutations begin here.
  for (const item of verifiedGroups) {
    const proposed = item.next ?? parseFieldGroupDefinition({ ...codeGroupDefinition(item.current), active: false })
    const nextHash = await canonicalFieldGroupHash(proposed)
    const nextRevision = item.next && (item.row.origin !== 'code' || item.row.canonicalHash !== nextHash)
      ? Number(item.row.currentRevision) + 1
      : Number(item.row.currentRevision)
    if (item.strategy.kind === 'migrateValues') {
      await applyGroupValueMigration(tx, item.meta.key,
        await planGroupValueMigration(tx, item.current, proposed, nextRevision, item.corpus, item.strategy, item.meta.incompatibilities, context))
    } else if (item.strategy.kind === 'purgeValues') {
      if (!destructive || !item.backup) throw new FieldsLifecycleError('backup-invalid', 'verified destructive dependencies disappeared')
      const event: FieldsDestructiveEvent = Object.freeze({ operationId: input.operationId, principalId: authorized.principal.id, definitionKind: 'group', definitionKey: item.meta.key, strategy: freezeStorage(item.strategy, 'strategy'), authorizationPolicyVersion: item.meta.policyVersion, corpusVersion: item.meta.corpusVersion, corpusHash: item.meta.corpusHash, previewToken: item.impactToken, affectedCounts: item.meta.counts, backup: item.backup })
      await destructive.effects.audit.record(tx, event)
      await destructive.effects.outbox.enqueue(tx, event)
      await purgeGroupCorpus(tx, item.meta.key, item.corpus)
    }
  }
  for (const item of verifiedOptions) {
    if (item.strategy.kind !== 'purge') continue
    if (!destructive || !item.backup) throw new FieldsLifecycleError('backup-invalid', 'verified destructive dependencies disappeared')
    const event: FieldsDestructiveEvent = Object.freeze({ operationId: input.operationId, principalId: authorized.principal.id, definitionKind: 'optionsPage', definitionKey: item.meta.key, strategy: freezeStorage(item.strategy, 'strategy'), authorizationPolicyVersion: item.meta.policyVersion, corpusVersion: item.meta.corpusVersion, corpusHash: item.meta.corpusHash, previewToken: item.impactToken, affectedCounts: item.meta.counts, backup: item.backup })
    await destructive.effects.audit.record(tx, event)
    await destructive.effects.outbox.enqueue(tx, event)
    await tx.execute(sql`DELETE FROM field_value_nodes WHERE entity_type='options' AND entity_id=${item.meta.key}`)
    await tx.execute(sql`DELETE FROM field_revisions WHERE entity_type='options' AND entity_id=${item.meta.key}`)
  }
  for (const item of verifiedBlocks) {
    if (item.strategy.kind === 'mapDefinition') {
      if (!item.replacement) throw new FieldsLifecycleError('validation', 'replacement block disappeared after verification')
      await blocksModule.__fieldBlockLifecycleInternals.applyBlockMap(tx, item.corpus, item.meta.key, item.replacement)
    } else if (item.strategy.kind === 'purgeWithBackup') {
      if (!destructive || !item.backup) throw new FieldsLifecycleError('backup-invalid', 'verified destructive dependencies disappeared')
      const event: FieldsDestructiveEvent = Object.freeze({ operationId: input.operationId, principalId: authorized.principal.id, definitionKind: 'block', definitionKey: item.meta.key, strategy: freezeStorage(item.strategy, 'strategy'), authorizationPolicyVersion: item.meta.policyVersion, corpusVersion: item.meta.corpusVersion, corpusHash: item.meta.corpusHash, previewToken: item.impactToken, affectedCounts: item.meta.counts, backup: item.backup })
      await destructive.effects.audit.record(tx, event)
      await destructive.effects.outbox.enqueue(tx, event)
      await blocksModule.__fieldBlockLifecycleInternals.purgeBlockCorpus(tx, item.corpus)
    }
  }

  const changedKeys: string[] = []
  const currentGroupRows = await finalGroupRows(tx)
  for (const code of next.groups) {
    const definition = codeGroupDefinition(code), canonicalHash = await canonicalFieldGroupHash(definition), existing = currentGroupRows.find((row) => row.key === definition.key), now = new Date().toISOString()
    if (!existing) {
      await tx.execute(sql`INSERT INTO field_group_definitions (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at) VALUES (${definition.key},'code',1,true,1,${canonicalHash},${JSON.stringify(definition)},${now},${now})`)
      await tx.execute(sql`INSERT INTO field_definition_versions (group_key,revision,canonical_hash,definition,origin,created_at) VALUES (${definition.key},1,${canonicalHash},${JSON.stringify(definition)},'code',${now})`)
      changedKeys.push(`group:${definition.key}`)
    } else if (existing.origin !== 'code' || existing.canonicalHash !== canonicalHash || !lifecycleBool(existing.active)) {
      const version = Number(existing.version) + 1
      const revisionChanged = existing.origin !== 'code' || existing.canonicalHash !== canonicalHash
      const revision = Number(existing.currentRevision) + (revisionChanged ? 1 : 0)
      if (revisionChanged) await tx.execute(sql`INSERT INTO field_definition_versions (group_key,revision,canonical_hash,definition,origin,created_at) VALUES (${definition.key},${revision},${canonicalHash},${JSON.stringify(definition)},'code',${now})`)
      const shadowed = existing.origin === 'db' ? Number(existing.version) : existing.shadowedDbVersion
      await tx.execute(sql`UPDATE field_group_definitions SET origin='code',version=${version},active=true,current_revision=${revision},canonical_hash=${canonicalHash},definition=${JSON.stringify(definition)},shadowed_db_version=${shadowed},updated_at=${now} WHERE key=${definition.key}`)
      changedKeys.push(`group:${definition.key}`)
    }
  }
  for (const existing of currentGroupRows.filter((row) => row.origin === 'code' && lifecycleBool(row.active) && !nextGroups.has(row.key))) {
    await tx.execute(sql`UPDATE field_group_definitions SET version=${Number(existing.version)+1},active=false,updated_at=${new Date().toISOString()} WHERE key=${existing.key} AND version=${Number(existing.version)}`)
    changedKeys.push(`group:${existing.key}`)
  }

  const currentOptionRows = await optionsModule.__optionsLifecycleInternals.readOptionRows(tx)
  for (const code of next.optionsPages) {
    const definition = optionsModule.__optionsLifecycleInternals.normalizeOptionsPage(code), canonicalHash = await fieldsRequestHash(definition), existing = currentOptionRows.find((row) => row.key === definition.key), now = new Date().toISOString()
    if (!existing) {
      await tx.execute(sql`INSERT INTO field_options_definitions (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at) VALUES (${definition.key},'code',1,true,1,${canonicalHash},${JSON.stringify(definition)},${now},${now})`)
      await tx.execute(sql`INSERT INTO field_options_definition_versions (options_key,revision,canonical_hash,definition,origin,created_at) VALUES (${definition.key},1,${canonicalHash},${JSON.stringify(definition)},'code',${now})`)
      changedKeys.push(`options:${definition.key}`)
    } else if (existing.origin !== 'code' || existing.canonicalHash !== canonicalHash || !lifecycleBool(existing.active)) {
      const version = Number(existing.version) + 1, revisionChanged = existing.origin !== 'code' || existing.canonicalHash !== canonicalHash, revision = Number(existing.currentRevision) + (revisionChanged ? 1 : 0)
      if (revisionChanged) await tx.execute(sql`INSERT INTO field_options_definition_versions (options_key,revision,canonical_hash,definition,origin,created_at) VALUES (${definition.key},${revision},${canonicalHash},${JSON.stringify(definition)},'code',${now})`)
      const shadowed = existing.origin === 'db' ? Number(existing.version) : existing.shadowedDbVersion
      await tx.execute(sql`UPDATE field_options_definitions SET origin='code',version=${version},active=true,current_revision=${revision},canonical_hash=${canonicalHash},definition=${JSON.stringify(definition)},shadowed_db_version=${shadowed},updated_at=${now} WHERE key=${definition.key}`)
      changedKeys.push(`options:${definition.key}`)
    }
  }
  for (const existing of currentOptionRows.filter((row) => row.origin === 'code' && lifecycleBool(row.active) && !nextOptions.has(row.key))) {
    await tx.execute(sql`UPDATE field_options_definitions SET version=${Number(existing.version)+1},active=false,updated_at=${new Date().toISOString()} WHERE key=${existing.key} AND version=${Number(existing.version)}`)
    changedKeys.push(`options:${existing.key}`)
  }

  const currentBlockRows = await blocksModule.__fieldBlockLifecycleInternals.readCurrentRows(tx)
  for (const code of next.blocks) {
    const definition = blocksModule.__fieldBlockLifecycleInternals.normalizeDefinition(code), canonicalHash = await fieldsRequestHash(definition), existing = currentBlockRows.find((row) => row.key === definition.key), now = new Date().toISOString()
    if (!existing) {
      await tx.execute(sql`INSERT INTO field_block_definitions (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at) VALUES (${definition.key},'code',1,true,1,${canonicalHash},${JSON.stringify(definition)},${now},${now})`)
      await tx.execute(sql`INSERT INTO field_block_definition_versions (block_key,revision,canonical_hash,definition,origin,created_at) VALUES (${definition.key},1,${canonicalHash},${JSON.stringify(definition)},'code',${now})`)
      changedKeys.push(`block:${definition.key}`)
    } else if (existing.origin !== 'code' || existing.canonicalHash !== canonicalHash || !lifecycleBool(existing.active)) {
      const version = Number(existing.version) + 1, revisionChanged = existing.origin !== 'code' || existing.canonicalHash !== canonicalHash, revision = Number(existing.currentRevision) + (revisionChanged ? 1 : 0)
      if (revisionChanged) await tx.execute(sql`INSERT INTO field_block_definition_versions (block_key,revision,canonical_hash,definition,origin,created_at) VALUES (${definition.key},${revision},${canonicalHash},${JSON.stringify(definition)},'code',${now})`)
      const shadowed = existing.origin === 'db' ? Number(existing.version) : existing.shadowedDbVersion
      await tx.execute(sql`UPDATE field_block_definitions SET origin='code',version=${version},active=true,current_revision=${revision},canonical_hash=${canonicalHash},definition=${JSON.stringify(definition)},shadowed_db_version=${shadowed},updated_at=${now} WHERE key=${definition.key}`)
      changedKeys.push(`block:${definition.key}`)
    }
  }
  for (const existing of currentBlockRows.filter((row) => row.origin === 'code' && lifecycleBool(row.active) && !nextBlocks.has(row.key))) {
    await tx.execute(sql`UPDATE field_block_definitions SET version=${Number(existing.version)+1},active=false,updated_at=${new Date().toISOString()} WHERE key=${existing.key} AND version=${Number(existing.version)}`)
    changedKeys.push(`block:${existing.key}`)
  }

  await writeFieldsReceipt(tx, { operationId: input.operationId, kind: 'fields:reconcile-code', context: authorized, requestHash, result: freezeStorage(next, 'result') })
  const event: FieldsDefinitionEvent = Object.freeze({
    id: crypto.randomUUID(), version: 1, kind: 'codeRegistryReconciled', operationId: input.operationId,
    principalId: authorized.principal.id, fromVersion: plan.fromVersion, toVersion: next.version,
    changedKeys: Object.freeze([...new Set(changedKeys)].sort()),
    strategiesHash: await fieldsRequestHash({ groupStrategies: input.groupStrategies, optionsStrategies: input.optionsStrategies, blockStrategies: input.blockStrategies }),
    corpusHashes: Object.freeze([...new Set(corpusHashes)].sort()), affectedCounts: Object.freeze(affectedCounts),
  })
  await effects.audit(tx, event)
  await effects.enqueue(tx, event)
  return next
}

export interface FieldsBackupGroupDefinitionSnapshot { readonly key: string; readonly definition: FieldGroup; readonly revision?: number }
export interface FieldsBackupOptionsDefinitionSnapshot { readonly key: string; readonly definition: Omit<CodeOptionsPage, 'origin'>; readonly active: boolean }
export interface FieldsBackupBlockDefinitionSnapshot {
  readonly key: string
  readonly definition: Omit<CodeFieldBlock, 'origin'>
  readonly active: boolean
  readonly native?: {
    readonly version: number
    readonly currentRevision: number
    readonly revisions: readonly {
      readonly revision: number
      readonly canonicalHash: string
      readonly definition: Omit<CodeFieldBlock, 'origin'>
      readonly createdAt: string
      readonly origin: 'code' | 'db' | 'import'
    }[]
  }
}
export interface FieldsBackupValueSnapshot {
  readonly ref: EntityRef
  readonly groupKey: string
  readonly definitionRevision: number
  readonly values: FieldStorageValue
}
export interface FieldsBackupBlockDocumentSnapshot {
  readonly ref: EntityRef
  readonly document: FieldStorageValue
  readonly definitionVersions: Readonly<Record<string, number>>
  readonly parentRevisionId: string
  readonly native?: FieldsBackupBlockDocumentMetadata
}
interface FieldsBackupBlockDocumentMetadata { readonly version: number; readonly updatedAt: string; readonly updatedBy: string }
export interface FieldsBackupReusableBlockSnapshot {
  readonly id: string
  readonly document: FieldStorageValue
  readonly definitionVersions: Readonly<Record<string, number>>
  readonly deletedAt?: string | null
  readonly native?: FieldsBackupBlockDocumentMetadata
}
export interface FieldsBackupRevisionSnapshot {
  readonly id: string
  readonly ref: EntityRef
  readonly parentRevisionId: string
  readonly parentAutosaveId?: string
  readonly kind: 'revision' | 'autosave'
  readonly retentionClass?: string
  readonly definitionVersions: Readonly<Record<string, number>>
  readonly values: FieldStorageValue
  readonly blockDocument?: FieldStorageValue
  readonly createdAt: string
  readonly createdBy: string
  readonly sourceVersion: string
}
export interface FieldsBackupPayload {
  readonly version: 1
  readonly groupDefinitions?: readonly FieldsBackupGroupDefinitionSnapshot[]
  readonly optionsDefinitions?: readonly FieldsBackupOptionsDefinitionSnapshot[]
  readonly blockDefinitions?: readonly FieldsBackupBlockDefinitionSnapshot[]
  readonly values?: readonly FieldsBackupValueSnapshot[]
  readonly blockDocuments?: readonly FieldsBackupBlockDocumentSnapshot[]
  readonly reusableBlocks?: readonly FieldsBackupReusableBlockSnapshot[]
  readonly revisions?: readonly FieldsBackupRevisionSnapshot[]
}

export interface D1OptionsPageBackupRestoreSource {
  readonly codePages?: readonly CodeOptionsPage[]
  readBackup(db: Pick<D1Client, 'execute'>, pageKey: string, backupId: string): Promise<FieldsBackupSnapshot>
}
export interface D1OptionsPageBackupRestoreInput extends D1OptionsPageBackupRestoreSource {
  readonly operationId: string
  prepareAuthority(db: Pick<D1Client, 'prepare'>, pageKey: string, policyVersion: string): readonly D1BatchItem[] | Promise<readonly D1BatchItem[]>
  prepareAudit(db: Pick<D1Client, 'prepare'>, event: FieldsBackupRestoreEvent): readonly D1BatchItem[] | Promise<readonly D1BatchItem[]>
  prepareOutbox(db: Pick<D1Client, 'prepare'>, event: FieldsBackupRestoreEvent): readonly D1BatchItem[] | Promise<readonly D1BatchItem[]>
}
export type D1OptionsPageBackupRestorePreview = Omit<FieldsBackupRestoreResult, 'operationId'>
export interface D1FieldGroupBackupRestoreSource extends FieldGroupChangeSources {
  readBackup(db: Pick<D1Client, 'execute'>, groupKey: string, backupId: string): Promise<FieldsBackupSnapshot>
}
export interface D1FieldGroupBackupRestoreInput extends D1FieldGroupBackupRestoreSource,
  Pick<D1OptionsPageBackupRestoreInput, 'operationId' | 'prepareAuthority' | 'prepareAudit' | 'prepareOutbox'> {}

function backupString(value: unknown, field: string, max = 512): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) throw new FieldsLifecycleError('backup-invalid', `${field} must be a bounded non-empty string`)
  return value
}
function backupRef(value: unknown, field: string): EntityRef {
  const record = lifecycleRecord(value, field)
  return Object.freeze({ entityType: backupString(record.entityType, `${field}.entityType`, 256), entityId: backupString(record.entityId, `${field}.entityId`, 512) })
}
function backupVersions(value: unknown, field: string): Readonly<Record<string, number>> {
  const record = lifecycleRecord(value, field), output: Record<string, number> = {}
  for (const [key, raw] of Object.entries(record)) { const revision = Number(raw); if (!Number.isSafeInteger(revision) || revision < 1) throw new FieldsLifecycleError('backup-invalid', `${field}.${key} must be a positive revision`); output[key] = revision }
  return Object.freeze(output)
}
function backupArray(value: unknown, field: string, max = 5000): readonly unknown[] {
  if (value === undefined) return Object.freeze([])
  if (!Array.isArray(value) || value.length > max) throw new FieldsLifecycleError('backup-invalid', `${field} must be a bounded array`)
  return value
}
function backupNativeDocument(value: unknown): FieldsBackupBlockDocumentMetadata | undefined {
  if (value === undefined) return undefined
  const row = lifecycleRecord(value, 'backup document metadata')
  const version = Number(row.version), updatedAt = backupString(row.updatedAt, 'updatedAt')
  if (!Number.isSafeInteger(version) || version < 1 || !Number.isFinite(Date.parse(updatedAt))) {
    throw new FieldsLifecycleError('backup-invalid', 'backup document metadata is invalid')
  }
  return { version, updatedAt, updatedBy: backupString(row.updatedBy, 'updatedBy') }
}
export async function parseFieldsBackupPayload(value: FieldStorageValue): Promise<FieldsBackupPayload> {
  const root = lifecycleRecord(value, 'backup payload')
  if (root.version !== 1) throw new FieldsLifecycleError('backup-invalid', 'backup payload version must be 1')
  const groups: FieldsBackupGroupDefinitionSnapshot[] = [], groupKeys = new Set<string>()
  for (const [index, raw] of backupArray(root.groupDefinitions, 'groupDefinitions').entries()) {
    const item = lifecycleRecord(raw, `groupDefinitions.${index}`), definition = parseFieldGroupDefinition(item.definition), key = backupString(item.key, `groupDefinitions.${index}.key`, 128)
    if (definition.key !== key || groupKeys.has(key)) throw new FieldsLifecycleError('backup-invalid', 'backup group definition identity is invalid')
    const revision = item.revision
    if (revision !== undefined && (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1)) {
      throw new FieldsLifecycleError('backup-invalid', 'backup group definition revision is invalid')
    }
    groupKeys.add(key); groups.push(Object.freeze({ key, definition, ...(revision === undefined ? {} : { revision }) }))
  }
  const optionsModule = await import('./options.js'), options: FieldsBackupOptionsDefinitionSnapshot[] = [], optionKeys = new Set<string>()
  for (const [index, raw] of backupArray(root.optionsDefinitions, 'optionsDefinitions').entries()) {
    const item = lifecycleRecord(raw, `optionsDefinitions.${index}`), key = backupString(item.key, `optionsDefinitions.${index}.key`, 128)
    const definition = optionsModule.__optionsLifecycleInternals.normalizeOptionsPage(item.definition as never)
    if (definition.key !== key || optionKeys.has(key) || typeof item.active !== 'boolean') throw new FieldsLifecycleError('backup-invalid', 'backup options definition identity is invalid')
    optionKeys.add(key); options.push(Object.freeze({ key, definition, active: item.active }))
  }
  const blocksModule = await import('./blocks.js'), blocks: FieldsBackupBlockDefinitionSnapshot[] = [], blockKeys = new Set<string>()
  for (const [index, raw] of backupArray(root.blockDefinitions, 'blockDefinitions').entries()) {
    const item = lifecycleRecord(raw, `blockDefinitions.${index}`), key = backupString(item.key, `blockDefinitions.${index}.key`, 128)
    const definition = blocksModule.__fieldBlockLifecycleInternals.normalizeDefinition(item.definition as never)
    if (definition.key !== key || blockKeys.has(key) || typeof item.active !== 'boolean') throw new FieldsLifecycleError('backup-invalid', 'backup block definition identity is invalid')
    const native = item.native === undefined ? undefined : await blocksModule.__fieldBlockLifecycleInternals.parseNativeBlockBackup(item.native, key)
    blockKeys.add(key); blocks.push(Object.freeze({ key, definition, active: item.active, ...(native ? { native } : {}) }))
  }
  const values: FieldsBackupValueSnapshot[] = [], valueKeys = new Set<string>()
  for (const [index, raw] of backupArray(root.values, 'values', 20_000).entries()) {
    const item = lifecycleRecord(raw, `values.${index}`), ref = backupRef(item.ref, `values.${index}.ref`), groupKey = normalizedGroupKey(item.groupKey), definitionRevision = Number(item.definitionRevision)
    if (!Number.isSafeInteger(definitionRevision) || definitionRevision < 1) throw new FieldsLifecycleError('backup-invalid', 'backup value definition revision is invalid')
    const identity = `${ref.entityType}\u0000${ref.entityId}\u0000${groupKey}`
    if (valueKeys.has(identity)) throw new FieldsLifecycleError('backup-invalid', 'backup contains duplicate value entity/group snapshot')
    valueKeys.add(identity); values.push(Object.freeze({ ref, groupKey, definitionRevision, values: freezeStorage(item.values, `values.${index}.values`) }))
  }
  const blockDocuments: FieldsBackupBlockDocumentSnapshot[] = [], documentKeys = new Set<string>()
  for (const [index, raw] of backupArray(root.blockDocuments, 'blockDocuments', 10_000).entries()) {
    const item = lifecycleRecord(raw, `blockDocuments.${index}`), ref = backupRef(item.ref, `blockDocuments.${index}.ref`), identity = `${ref.entityType}\u0000${ref.entityId}`
    if (documentKeys.has(identity)) throw new FieldsLifecycleError('backup-invalid', 'backup contains duplicate block document snapshot')
    const native = backupNativeDocument(item.native)
    documentKeys.add(identity); blockDocuments.push(Object.freeze({ ref, document: freezeStorage(item.document, `blockDocuments.${index}.document`), definitionVersions: backupVersions(item.definitionVersions, `blockDocuments.${index}.definitionVersions`), parentRevisionId: backupString(item.parentRevisionId, `blockDocuments.${index}.parentRevisionId`), ...(native ? { native } : {}) }))
  }
  const reusableBlocks: FieldsBackupReusableBlockSnapshot[] = [], reusableIds = new Set<string>()
  for (const [index, raw] of backupArray(root.reusableBlocks, 'reusableBlocks', 10_000).entries()) {
    const item = lifecycleRecord(raw, `reusableBlocks.${index}`), id = backupString(item.id, `reusableBlocks.${index}.id`)
    if (reusableIds.has(id)) throw new FieldsLifecycleError('backup-invalid', 'backup contains duplicate reusable block')
    const deletedAt = item.deletedAt === undefined || item.deletedAt === null ? item.deletedAt : backupString(item.deletedAt, `reusableBlocks.${index}.deletedAt`)
    if (typeof deletedAt === 'string' && Number.isNaN(new Date(deletedAt).getTime())) throw new FieldsLifecycleError('backup-invalid', 'backup reusable deletion date is invalid')
    const native = backupNativeDocument(item.native)
    reusableIds.add(id); reusableBlocks.push(Object.freeze({ id, document: freezeStorage(item.document, `reusableBlocks.${index}.document`), definitionVersions: backupVersions(item.definitionVersions, `reusableBlocks.${index}.definitionVersions`), ...(deletedAt === undefined ? {} : { deletedAt }), ...(native ? { native } : {}) }))
  }
  const revisions: FieldsBackupRevisionSnapshot[] = [], revisionIds = new Set<string>()
  for (const [index, raw] of backupArray(root.revisions, 'revisions', 20_000).entries()) {
    const item = lifecycleRecord(raw, `revisions.${index}`), id = backupString(item.id, `revisions.${index}.id`), ref = backupRef(item.ref, `revisions.${index}.ref`)
    if (revisionIds.has(id) || (item.kind !== 'revision' && item.kind !== 'autosave')) throw new FieldsLifecycleError('backup-invalid', 'backup revision identity is invalid')
    revisionIds.add(id)
    const createdAt = backupString(item.createdAt, `revisions.${index}.createdAt`), date = new Date(createdAt)
    if (Number.isNaN(date.getTime())) throw new FieldsLifecycleError('backup-invalid', 'backup revision timestamp is invalid')
    revisions.push(Object.freeze({ id, ref, parentRevisionId: backupString(item.parentRevisionId, `revisions.${index}.parentRevisionId`), ...(item.parentAutosaveId === undefined ? {} : { parentAutosaveId: backupString(item.parentAutosaveId, `revisions.${index}.parentAutosaveId`) }), kind: item.kind, ...(item.retentionClass === undefined ? {} : { retentionClass: backupString(item.retentionClass, `revisions.${index}.retentionClass`, 128) }), definitionVersions: backupVersions(item.definitionVersions, `revisions.${index}.definitionVersions`), values: freezeStorage(item.values, `revisions.${index}.values`), ...(item.blockDocument === undefined || item.blockDocument === null ? {} : { blockDocument: freezeStorage(item.blockDocument, `revisions.${index}.blockDocument`) }), createdAt: date.toISOString(), createdBy: backupString(item.createdBy, `revisions.${index}.createdBy`), sourceVersion: backupString(item.sourceVersion, `revisions.${index}.sourceVersion`) }))
  }
  return Object.freeze({ version: 1, ...(groups.length ? { groupDefinitions: Object.freeze(groups) } : {}), ...(options.length ? { optionsDefinitions: Object.freeze(options) } : {}), ...(blocks.length ? { blockDefinitions: Object.freeze(blocks) } : {}), ...(values.length ? { values: Object.freeze(values) } : {}), ...(blockDocuments.length ? { blockDocuments: Object.freeze(blockDocuments) } : {}), ...(reusableBlocks.length ? { reusableBlocks: Object.freeze(reusableBlocks) } : {}), ...(revisions.length ? { revisions: Object.freeze(revisions) } : {}) })
}

function restoreTargetKey(ref: EntityRef, groupKey?: string): string {
  return `${ref.entityType}\u0000${ref.entityId}${groupKey === undefined ? '' : `\u0000${groupKey}`}`
}
async function fieldsBackupDestinationState(db: FieldsLifecycleReader, payload: FieldsBackupPayload): Promise<FieldStorageValue> {
  const groups: FieldStorageValue[] = []
  for (const item of [...(payload.groupDefinitions ?? [])].sort((a,b)=>a.key.localeCompare(b.key))) {
    const row = await finalGroupRow(db, item.key)
    groups.push(freezeStorage(row ? { key: row.key, origin: row.origin, version: Number(row.version), active: lifecycleBool(row.active), revision: Number(row.currentRevision), hash: row.canonicalHash } : { key: item.key, missing: true }, 'destination.group'))
  }
  const options: FieldStorageValue[] = []
  for (const item of [...(payload.optionsDefinitions ?? [])].sort((a,b)=>a.key.localeCompare(b.key))) {
    const rows = await lifecycleExecute<Record<string,unknown>>(db, sql`SELECT key,origin,version,active,current_revision AS revision,canonical_hash AS hash FROM field_options_definitions WHERE key=${item.key} LIMIT 1`)
    const row=rows[0]
    options.push(freezeStorage(row ? { key: row.key, origin: row.origin, version: Number(row.version), active: lifecycleBool(row.active), revision: Number(row.revision), hash: row.hash } : { key: item.key, missing: true }, 'destination.options'))
  }
  const blocks: FieldStorageValue[] = []
  for (const item of [...(payload.blockDefinitions ?? [])].sort((a,b)=>a.key.localeCompare(b.key))) {
    const rows = await lifecycleExecute<Record<string,unknown>>(db, sql`SELECT key,origin,version,active,current_revision AS revision,canonical_hash AS hash FROM field_block_definitions WHERE key=${item.key} LIMIT 1`)
    const row=rows[0]
    blocks.push(freezeStorage(row ? { key: row.key, origin: row.origin, version: Number(row.version), active: lifecycleBool(row.active), revision: Number(row.revision), hash: row.hash } : { key: item.key, missing: true }, 'destination.blocks'))
  }
  const values: FieldStorageValue[] = []
  for (const item of [...(payload.values ?? [])].sort((a,b)=>restoreTargetKey(a.ref,a.groupKey).localeCompare(restoreTargetKey(b.ref,b.groupKey)))) {
    const rows = await lifecycleExecute<Record<string,unknown>>(db, sql`SELECT node_id AS "nodeId",definition_revision AS "definitionRevision",field_key AS "fieldKey",path,parent_node_id AS "parentNodeId",row_id AS "rowId",layout_key AS "layoutKey",node_kind AS "nodeKind",ordinal,is_null AS "isNull",value_text AS "valueText",value_number AS "valueNumber",value_boolean AS "valueBoolean",value_date_time AS "valueDateTime",value_ref AS "valueRef",value_json AS "valueJson" FROM field_value_nodes WHERE entity_type=${item.ref.entityType} AND entity_id=${item.ref.entityId} AND group_key=${item.groupKey} ORDER BY path`)
    values.push(freezeStorage({ ref:item.ref, groupKey:item.groupKey, rows }, 'destination.values'))
  }
  const documents: FieldStorageValue[] = []
  for (const item of [...(payload.blockDocuments ?? [])].sort((a,b)=>restoreTargetKey(a.ref).localeCompare(restoreTargetKey(b.ref)))) {
    const rows = await lifecycleExecute<Record<string,unknown>>(db, sql`SELECT version,document,definition_versions AS "definitionVersions",parent_revision_id AS "parentRevisionId" FROM field_block_documents WHERE entity_type=${item.ref.entityType} AND entity_id=${item.ref.entityId} LIMIT 1`)
    documents.push(freezeStorage({ ref:item.ref, current: rows[0] ?? null }, 'destination.documents'))
  }
  const reusable: FieldStorageValue[] = []
  for (const item of [...(payload.reusableBlocks ?? [])].sort((a,b)=>a.id.localeCompare(b.id))) {
    const rows = await lifecycleExecute<Record<string,unknown>>(db, sql`SELECT id,version,document,definition_versions AS "definitionVersions",deleted_at AS "deletedAt" FROM field_reusable_blocks WHERE id=${item.id} LIMIT 1`)
    reusable.push(freezeStorage({ id:item.id, current: rows[0] ?? null }, 'destination.reusable'))
  }
  const revisions: FieldStorageValue[] = []
  for (const item of [...(payload.revisions ?? [])].sort((a,b)=>a.id.localeCompare(b.id))) {
    const rows = await lifecycleExecute<Record<string,unknown>>(db, sql`SELECT id,entity_type AS "entityType",entity_id AS "entityId",kind,parent_revision_id AS "parentRevisionId",parent_autosave_id AS "parentAutosaveId",definition_versions AS "definitionVersions","values" AS "values",block_document AS "blockDocument",source_version AS "sourceVersion" FROM field_revisions WHERE id=${item.id} LIMIT 1`)
    revisions.push(freezeStorage({ id:item.id, current: rows[0] ?? null }, 'destination.revisions'))
  }
  return Object.freeze({ version:1, groups:Object.freeze(groups), options:Object.freeze(options), blocks:Object.freeze(blocks), values:Object.freeze(values), documents:Object.freeze(documents), reusable:Object.freeze(reusable), revisions:Object.freeze(revisions) })
}
export async function fieldsBackupDestinationHash(db: FieldsLifecycleReader, payload: FieldsBackupPayload): Promise<string> {
  return fieldsRequestHash(await fieldsBackupDestinationState(db,payload))
}
function manifestsEqual(left: FieldsBackupManifest, right: FieldsBackupManifest): boolean {
  return left.id===right.id&&left.scopeHash===right.scopeHash&&left.corpusVersion===right.corpusVersion&&left.corpusHash===right.corpusHash&&left.byteCount===right.byteCount&&left.immutable===true&&right.immutable===true&&JSON.stringify(Object.entries(left.itemCounts).sort())===JSON.stringify(Object.entries(right.itemCounts).sort())
}
function remapDefinitionVersions(value: Readonly<Record<string,number>>, groupRevisions: ReadonlyMap<string,number>, blockRevisions: ReadonlyMap<string,number>): Readonly<Record<string,number>> {
  const out: Record<string,number>={...value}
  for(const [key,revision] of groupRevisions){if(Object.prototype.hasOwnProperty.call(out,key))out[key]=revision;if(Object.prototype.hasOwnProperty.call(out,`group:${key}`))out[`group:${key}`]=revision}
  for(const [key,revision] of blockRevisions)if(Object.prototype.hasOwnProperty.call(out,`block:${key}`))out[`block:${key}`]=revision
  return Object.freeze(out)
}
function remapBlockDocument(value: unknown, groupRevisions: ReadonlyMap<string,number>, blockRevisions: ReadonlyMap<string,number>): unknown {
  const walk=(item:unknown):unknown=>{
    if(Array.isArray(item))return item.map(walk)
    if(typeof item!=='object'||item===null)return item
    const record=item as Record<string,unknown>,out:Record<string,unknown>={}
    for(const [key,child] of Object.entries(record))out[key]=walk(child)
    if(record.kind==='inline'&&typeof record.type==='string'&&blockRevisions.has(record.type))out.blockDefinitionRevision=blockRevisions.get(record.type)!
    if(typeof record.groupKey==='string'&&groupRevisions.has(record.groupKey))out.definitionRevision=groupRevisions.get(record.groupKey)!
    return out
  }
  return walk(value)
}

function fieldsContainPrivateCredential(fields: readonly AnyFieldDefinition[], context: FieldsContext): boolean {
  for (const field of fields) {
    if (field.type === 'password') return true
    if (field.type === 'group' || field.type === 'repeater') {
      if (fieldsContainPrivateCredential((field.settings as { fields: readonly AnyFieldDefinition[] }).fields, context)) return true
    }
    if (field.type === 'flexible') {
      for (const layout of (field.settings as { layouts: readonly { fields: readonly AnyFieldDefinition[] }[] }).layouts) {
        if (fieldsContainPrivateCredential(layout.fields, context)) return true
      }
    }
    if (field.type === 'clone') {
      if (!context.cloneResolver) return true
      if (fieldsContainPrivateCredential(context.cloneResolver.resolve(field), context)) return true
    }
  }
  return false
}
function backupPayloadEntityTypes(payload: FieldsBackupPayload): readonly string[] {
  const types = new Set<string>()
  for (const item of payload.values ?? []) types.add(item.ref.entityType)
  for (const item of payload.blockDocuments ?? []) types.add(item.ref.entityType)
  for (const item of payload.revisions ?? []) types.add(item.ref.entityType)
  if ((payload.optionsDefinitions?.length ?? 0) > 0) types.add('options')
  if ((payload.reusableBlocks?.length ?? 0) > 0) types.add('reusableBlock')
  if (types.size === 0) types.add('fields-definition')
  return Object.freeze([...types].sort())
}
export function restoredPayloadCounts(payload: FieldsBackupPayload): Readonly<Record<string, number>> {
  return Object.freeze({
    groupDefinitions: payload.groupDefinitions?.length ?? 0,
    optionsDefinitions: payload.optionsDefinitions?.length ?? 0,
    blockDefinitions: payload.blockDefinitions?.length ?? 0,
    values: payload.values?.length ?? 0,
    blockDocuments: payload.blockDocuments?.length ?? 0,
    reusableBlocks: payload.reusableBlocks?.length ?? 0,
    revisions: payload.revisions?.length ?? 0,
  })
}
async function encodeRestoredValueSnapshot(
  item: FieldsBackupValueSnapshot,
  definition: FieldGroup,
  definitionRevision: number,
  context: FieldsContext,
): Promise<readonly FieldValueNodeRow[]> {
  if (fieldsContainPrivateCredential(definition.fields, context)) {
    throw new FieldsLifecycleError('capability-unavailable', 'restoring current password-bearing values requires a private credential restore adapter')
  }
  const blocksModule = await import('./blocks.js')
  const values = await blocksModule.__fieldBlockLifecycleInternals.validateBlockFieldMap(definition.fields, item.values, context,
    `backup.values.${definition.key}`, 'stored-values')
  const ids = new Map<string,string>()
  return encodeFieldValueNodes(definition, values, {
    entityType: item.ref.entityType,
    entityId: item.ref.entityId,
    definitionRevision,
    nodeIdForPath: (path) => { let id=ids.get(path); if(!id){id=crypto.randomUUID();ids.set(path,id)} return id },
    ...(context.cloneResolver ? { cloneResolver: { resolve: (field) => context.cloneResolver!.resolve(field) } } : {}),
  })
}
async function writeRestoredValueSnapshot(
  tx: FieldsTransaction,
  item: FieldsBackupValueSnapshot,
  definition: FieldGroup,
  definitionRevision: number,
  context: FieldsContext,
): Promise<void> {
  const rows = await encodeRestoredValueSnapshot(item, definition, definitionRevision, context)
  await tx.execute(sql`DELETE FROM field_value_nodes WHERE entity_type=${item.ref.entityType} AND entity_id=${item.ref.entityId} AND group_key=${item.groupKey}`)
  for (const row of rows) await tx.execute(sql`
    INSERT INTO field_value_nodes
      (node_id,entity_type,entity_id,group_key,definition_revision,field_key,path,parent_node_id,row_id,layout_key,node_kind,ordinal,is_null,value_text,value_number,value_boolean,value_date_time,value_ref,value_json,created_at,updated_at)
    VALUES
      (${row.nodeId},${row.entityType},${row.entityId},${row.groupKey},${row.definitionRevision},${row.fieldKey},${row.path},${row.parentNodeId},${row.rowId},${row.layoutKey},${row.nodeKind},${row.ordinal},${row.isNull},${row.valueText},${row.valueNumber},${row.valueBoolean},${row.valueDateTime},${row.valueRef},${row.valueJson},${new Date().toISOString()},${new Date().toISOString()})
  `)
}
export async function requireRestoredDefinitionVersions(
  db: FieldsLifecycleReader,
  versions: Readonly<Record<string,number>>,
  resolveBlockVersion?: import('./blocks.js').FieldBlockDefinitionResolver['resolve'],
): Promise<void> {
  const blocksModule = await import('./blocks.js')
  for (const [identity, revision] of Object.entries(versions)) {
    if (identity.startsWith('block:')) {
      const version = resolveBlockVersion ? await resolveBlockVersion(identity.slice(6), revision)
        : await blocksModule.__fieldBlockLifecycleInternals.readBlockVersion(db, identity.slice(6), revision)
      if (!version) throw new FieldsLifecycleError('backup-invalid', `restored snapshot references missing block definition ${identity}@${revision}`)
    } else {
      const groupKey = identity.startsWith('group:') ? identity.slice(6) : identity
      try { await resolveFieldDefinitionVersion(db, groupKey, revision) }
      catch { throw new FieldsLifecycleError('backup-invalid', `restored snapshot references missing field definition ${groupKey}@${revision}`) }
    }
  }
}

async function readOptionsRestoreSource(db: Pick<D1Client, 'execute'>, key: string, backupId: string, context: FieldsContext,
  source: D1OptionsPageBackupRestoreSource) {
  if (typeof key !== 'string' || !/^[a-z][a-z0-9_-]{0,127}$/.test(key)) {
    throw new FieldsLifecycleError('validation', 'options page key must be normalized', 'pageKey')
  }
  backupString(backupId, 'backupId')
  const authorized = await assertFieldsAuthorized(context, 'manageDefinitions', { entityType: 'fields-options-definition', entityId: key })
  await assertFieldsAuthorized(context, 'write', { entityType: 'options', entityId: key })
  const { policyVersion } = await assertDefinitionMigration(context, ['options'])
  const { defineOptionsPage, __optionsLifecycleInternals: options } = await import('./options.js')
  const codePages = (source.codePages ?? []).map(defineOptionsPage)
  if (codePages.some(page => page.key === key)) throw new FieldsLifecycleError('validation', 'effective key is owned by code', key)
  const current = await options.readCurrentOptionsD1(db, key, authorized)
  if (current) await options.readCurrentOptionsRevisionD1(db, current.row)

  let snapshot: FieldsBackupSnapshot
  try { snapshot = await source.readBackup(db, key, backupId) }
  catch (error) {
    if (error instanceof FieldsLifecycleError && error.code === 'capability-unavailable') throw error
    throw new FieldsLifecycleError('backup-invalid', 'options backup is unavailable')
  }
  const manifest = snapshot?.manifest
  const counts = manifest?.itemCounts
  if (manifest?.id !== backupId || manifest.immutable !== true || !counts || Object.keys(counts).length !== 2 ||
      !Number.isSafeInteger(counts.values) || counts.values! < 0 || !Number.isSafeInteger(counts.revisions) || counts.revisions! < 0 ||
      !Number.isSafeInteger(manifest.byteCount) || manifest.byteCount < 1 || manifest.byteCount > 900_000 ||
      groupD1Encoder.encode(JSON.stringify(snapshot.payload)).byteLength !== manifest.byteCount) {
    throw new FieldsLifecycleError('backup-invalid', 'options backup manifest is malformed')
  }
  const verified: FieldsBackupManifest = Object.freeze({
    id: backupId, scopeHash: backupString(manifest.scopeHash, 'scopeHash'),
    corpusVersion: backupString(manifest.corpusVersion, 'corpusVersion'), corpusHash: backupString(manifest.corpusHash, 'corpusHash'),
    itemCounts: Object.freeze({ values: counts.values!, revisions: counts.revisions! }), byteCount: manifest.byteCount, immutable: true,
  })
  const payload = await parseFieldsBackupPayload(snapshot.payload)
  const [page] = payload.optionsDefinitions ?? []
  if (payload.optionsDefinitions?.length !== 1 || page?.key !== key || payload.groupDefinitions || payload.blockDefinitions ||
      payload.blockDocuments || payload.reusableBlocks || (payload.revisions?.length ?? 0) !== counts.revisions ||
      [...(payload.values ?? []), ...(payload.revisions ?? [])].some(({ ref }) => ref.entityType !== 'options' || ref.entityId !== key)) {
    throw new FieldsLifecycleError('backup-invalid', 'backup does not contain exactly the requested Options Page corpus')
  }
  assertPrincipalCapability(authorized, page.definition.manageCapability)
  return { authorized, policyVersion, manifest: verified, payload, page, current, codePages, options }
}

async function resolveOptionsRestoreDestination(db: Pick<D1Client, 'execute'>, source: Awaited<ReturnType<typeof readOptionsRestoreSource>>) {
  const { current, page, payload, options, codePages } = source
  const { key, definition, active } = page
  const hierarchy = await options.readOptionsHierarchyD1(db)
  const live = hierarchy.rows.find(row => row.key === key)
  if (JSON.stringify(live ?? null) !== JSON.stringify(current?.row ?? null)) {
    throw new FieldsLifecycleError('corpus-drift', 'options destination changed during preparation')
  }
  const version = (current?.page.version ?? 0) + 1
  const revision = Number(current?.row.currentRevision ?? 0) + 1
  if (!Number.isSafeInteger(version) || version < 1 || !Number.isSafeInteger(revision) || revision < 1) {
    throw new FieldsLifecycleError('validation', 'options definition capacity reached')
  }
  const canonicalHash = await fieldsRequestHash(definition)
  const next = { key, origin: 'db' as const, version, active, currentRevision: revision, canonicalHash,
    definition: JSON.stringify(definition), shadowedDbVersion: null }
  options.mergePages([...hierarchy.rows.filter(row => row.key !== key), next], codePages)

  const [ownership] = await db.execute<{ safe: number }>(sql`SELECT ${options.optionsNoForeignChildren(key)} AND NOT EXISTS (
    SELECT 1 FROM field_value_nodes n WHERE n.entity_type = 'options' AND n.entity_id = ${key}
      AND NOT ${options.optionsSessionIsVisible(sql`n.host_session_id`)}
  ) AND NOT EXISTS (SELECT 1 FROM field_options_definitions p WHERE p.key = ${key}
    AND NOT ${options.optionsSessionIsVisible(sql`p.host_session_id`)}) AS safe`)
  if (ownership?.safe !== 1) throw new FieldsLifecycleError('corpus-drift', 'options destination has staged or externally referenced state')
  const destination = await fieldsBackupDestinationState(db, payload)
  const revisions = lifecycleRecord(destination, 'options restore destination').revisions as readonly Record<string, unknown>[]
  if (revisions.some(row => row.current !== null)) throw new FieldsLifecycleError('corpus-drift', 'backup revision already exists at destination')
  return { next, destinationCorpusHash: await fieldsRequestHash(destination) }
}

/** Preview an authorized, one-page Options backup restore on native D1. */
export async function previewOptionsPageBackupRestoreD1(db: Pick<D1Client, 'execute'>, pageKey: string, backupId: string,
  context: FieldsContext, input: D1OptionsPageBackupRestoreSource): Promise<D1OptionsPageBackupRestorePreview> {
  const source = await readOptionsRestoreSource(db, pageKey, backupId, context, input)
  const { destinationCorpusHash } = await resolveOptionsRestoreDestination(db, source)
  return Object.freeze({ manifestId: backupId, destinationCorpusHash, restoredCounts: restoredPayloadCounts(source.payload) })
}

export function insertBackupRestoreRows(table: string, columns: readonly string[], rows: readonly (readonly unknown[])[]): SQL {
  const named = rows.map(row => Object.fromEntries(columns.map((name, index) => [name, row[index]])))
  return sql`INSERT INTO ${sql.identifier(table)} (${sql.join(columns.map(name => sql.identifier(name)), sql`, `)}) ${groupD1ExpectedRows(named, columns)}`
}

export async function backupRestoreDataD1(db: FieldsLifecycleReader, payload: FieldsBackupPayload, context: FieldsContext,
  options: { replaceValues?: boolean; validateDocument?: (document: FieldStorageValue) => Promise<void>;
    resolveBlockVersion?: import('./blocks.js').FieldBlockDefinitionResolver['resolve'] } = {}): Promise<readonly SQL[]> {
  const writes: SQL[] = []
  const nodes: FieldValueNodeRow[] = []
  const now = new Date().toISOString()
  for (const item of payload.values ?? []) {
    const pinned = await resolveFieldDefinitionVersion(db, item.groupKey, item.definitionRevision).catch(() => {
      throw new FieldsLifecycleError('backup-invalid', 'backup current value definition is unavailable')
    })
    nodes.push(...await encodeRestoredValueSnapshot(item, pinned.definition, item.definitionRevision, context))
    if (options.replaceValues) writes.push(sql`DELETE FROM field_value_nodes WHERE entity_type=${item.ref.entityType} AND entity_id=${item.ref.entityId} AND group_key=${item.groupKey}`)
  }
  if (nodes.length > 0) {
    writes.push(insertBackupRestoreRows('field_value_nodes', groupMigrationNodeColumns, nodes.map(row => groupMigrationNodeValues(row, now))))
  }
  const revisions = payload.revisions ?? []
  if (revisions.length > 0) {
    const blocks = await import('./blocks.js')
    const blockRegistry = !options.validateDocument && revisions.some(item => item.blockDocument !== undefined) ? await blocks.resolveFieldBlocks(db) : undefined
    const reusable = blocks.createReusableBlockResolver(db)
    for (const item of revisions) {
      await requireRestoredDefinitionVersions(db, item.definitionVersions, options.resolveBlockVersion)
      if (item.blockDocument !== undefined) {
        if (options.validateDocument) await options.validateDocument(item.blockDocument)
        else await blocks.validateBlockDocument(item.blockDocument as unknown as import('./blocks.js').BlockDocument,
          blockRegistry!, reusable, context, blocks.DEFAULT_BLOCK_POLICY)
      }
    }
    writes.push(insertBackupRestoreRows('field_revisions', [
      'id', 'entity_type', 'entity_id', 'parent_revision_id', 'parent_autosave_id', 'kind', 'retention_class',
      'definition_versions', 'values', 'block_document', 'created_at', 'created_by', 'source_version',
    ], revisions.map(item => [item.id, item.ref.entityType, item.ref.entityId, item.parentRevisionId, item.parentAutosaveId ?? null,
      item.kind, item.retentionClass ?? null, JSON.stringify(item.definitionVersions), JSON.stringify(item.values),
      item.blockDocument === undefined ? null : JSON.stringify(item.blockDocument), item.createdAt, item.createdBy, item.sourceVersion])))
  }
  return writes
}

export function observeBackupRestoreD1(db: Pick<D1Client, 'execute' | 'prepare'>) {
  const observations = new Map<string, { rows: readonly Record<string, unknown>[]; guard: SQL }>()
  const reader: Pick<D1Client, 'execute'> = Object.freeze({
    async execute<Row extends Record<string, unknown>>(query: SQLWrapper): Promise<readonly Row[]> {
      const compiled = groupD1Dialect.sqlToQuery(query.getSQL())
      const identity = JSON.stringify([compiled.sql, compiled.params])
      const cached = observations.get(identity)
      if (cached) return cached.rows as readonly Row[]
      if (observations.size >= 24) throw new FieldsLifecycleError('capability-unavailable', 'backup restore exceeds the D1 query limit')
      assertGroupD1StatementBounds(query)
      const rows = await db.execute<Row>(query)
      const guard = exactGroupRows(query, rows)
      assertGroupD1StatementBounds(guard)
      observations.set(identity, { rows, guard })
      return rows
    },
  })
  const verifyBackup = (read: D1OptionsPageBackupRestoreSource['readBackup']): D1OptionsPageBackupRestoreSource['readBackup'] => async (source, key, id) => {
    const before = observations.size
    const snapshot = await read(source, key, id)
    if (observations.size === before) throw new FieldsLifecycleError('backup-invalid', 'an exact backup row read is required')
    return snapshot
  }
  const prepareGuards = () => [...observations.values()].map(({ guard }) => db.prepare(guard))
  const contribute = (result: FieldsBackupRestoreResult, authority: readonly D1BatchItem[], writes: readonly SQL[],
    effects: readonly D1BatchItem[] = []): D1PreparedContribution<FieldsBackupRestoreResult> => {
    if (observations.size * 2 + authority.length + effects.length + writes.length > 50) {
      throw new FieldsLifecycleError('capability-unavailable', 'backup restore exceeds the D1 query limit')
    }
    for (const write of writes) assertGroupD1StatementBounds(write)
    const statements = prepareGuards()
    const first = statements.shift()!
    return Object.freeze({ items: Object.freeze([first, ...statements, ...authority, ...writes.map(write => db.prepare(write)), ...effects] as const), result })
  }
  return { reader, verifyBackup, contribute, prepareGuards }
}

/** Prepare a verified Options Page restore for atomically composing with its host effects. */
export async function prepareRestoreOptionsPageBackupD1(db: Pick<D1Client, 'execute' | 'prepare'>, pageKey: string, backupId: string,
  destinationCorpusHash: string, context: FieldsContext, input: D1OptionsPageBackupRestoreInput): Promise<D1PreparedContribution<FieldsBackupRestoreResult>> {
  const operationId = backupString(input.operationId, 'operationId', 256)
  if (!/^[a-f0-9]{64}$/.test(destinationCorpusHash)) throw new FieldsLifecycleError('validation', 'invalid options restore destination hash')
  const { reader, verifyBackup, contribute } = observeBackupRestoreD1(db)
  const readBackup = verifyBackup(input.readBackup)
  const source = await readOptionsRestoreSource(reader, pageKey, backupId, context, { ...input, readBackup })
  const { manifest, payload, authorized, policyVersion, current } = source
  const kind = 'fields:d1-restore-options-backup'
  const requestHash = await fieldsRequestHash({ pageKey, manifest, payload, destinationCorpusHash })
  const restoredCounts = restoredPayloadCounts(payload)
  const result = Object.freeze({ operationId, manifestId: backupId, destinationCorpusHash, restoredCounts })
  const prepare = Object.freeze({ prepare: db.prepare.bind(db) })
  const authority = await input.prepareAuthority(prepare, pageKey, policyVersion)
  if (!Array.isArray(authority) || authority.length === 0) throw new FieldsLifecycleError('capability-unavailable', 'options restore requires prepared authority')
  const receipt = await readFieldsReceipt(reader, operationId)
  if (receipt) {
    assertReceiptReplay(receipt, { kind, context: authorized, requestHash })
    const stored = lifecycleRecord(receipt.result, 'options restore receipt')
    const revision = Number(stored.revision)
    const canonicalHash = await fieldsRequestHash(source.page.definition)
    if (!current || !Number.isSafeInteger(revision) || revision < 1 || stored.canonicalHash !== canonicalHash ||
        await fieldsRequestHash(stored.result) !== await fieldsRequestHash(result)) {
      throw new FieldsLifecycleError('integrity', 'committed options restore receipt is unavailable')
    }
    await source.options.readOptionsRevisionD1(reader, pageKey, revision, canonicalHash)
    return contribute(result, authority, [])
  }

  const destination = await resolveOptionsRestoreDestination(reader, source)
  if (destination.destinationCorpusHash !== destinationCorpusHash) throw new FieldsLifecycleError('corpus-drift', 'backup restore destination changed')
  const { next } = destination
  const now = new Date().toISOString()
  const definition = current ? sql`UPDATE field_options_definitions SET origin = 'db', version = ${next.version}, active = ${next.active},
    current_revision = ${next.currentRevision}, canonical_hash = ${next.canonicalHash}, definition = ${next.definition},
    shadowed_db_version = NULL, host_session_id = NULL, updated_at = ${now} WHERE key = ${pageKey} AND version = ${current.page.version}`
    : sql`INSERT INTO field_options_definitions (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at)
      VALUES (${pageKey},'db',1,${next.active},1,${next.canonicalHash},${next.definition},${now},${now})`
  const immutable = sql`INSERT INTO field_options_definition_versions (options_key,revision,canonical_hash,definition,origin,created_at)
    VALUES (${pageKey},${next.currentRevision},${next.canonicalHash},${next.definition},'db',${now})`
  const data = await backupRestoreDataD1(reader, payload, context, { replaceValues: true })
  const event: FieldsBackupRestoreEvent = Object.freeze({ kind: 'backupRestored', operationId, principalId: authorized.principal.id,
    authorizationPolicyVersion: policyVersion, manifest, destinationCorpusHash, restoredCounts })
  const [audit, outbox] = await Promise.all([input.prepareAudit(prepare, event), input.prepareOutbox(prepare, event)])
  if (!Array.isArray(audit) || audit.length === 0 || !Array.isArray(outbox) || outbox.length === 0) {
    throw new FieldsLifecycleError('capability-unavailable', 'options restore requires prepared audit and outbox')
  }
  const writeReceipt = fieldsReceiptWrite({ operationId, kind, context: authorized, requestHash,
    result: freezeStorage({ result, revision: next.currentRevision, canonicalHash: next.canonicalHash }) })
  return contribute(result, authority, [immutable, definition, d1AssertPreviousChanges(1).getSQL(), ...data, writeReceipt], [...audit, ...outbox])
}

async function readGroupRestoreSource(db: Pick<D1Client, 'execute'>, key: string, backupId: string,
  context: FieldsContext, input: D1FieldGroupBackupRestoreSource) {
  const groupKey = normalizedGroupKey(key)
  backupString(backupId, 'backupId')
  const authorized = await assertFieldsAuthorized(context, 'manageDefinitions', groupDefinitionRef(groupKey))
  assertGroupKeyWritable(groupKey, input)
  const current = await finalGroupRow(db, groupKey)
  if (!current || current.origin === 'code') throw new FieldsLifecycleError('not-found', 'field group restore is unavailable')
  await assertD1GroupRevision(db, current)
  let backup: FieldsBackupSnapshot
  try { backup = await input.readBackup(db, groupKey, backupId) }
  catch { throw new FieldsLifecycleError('backup-invalid', 'field group backup is unavailable') }
  const stored = backup?.manifest
  const countKeys = ['nodes', 'entities', 'documents', 'revisions'] as const
  if (stored?.id !== backupId || stored.immutable !== true || !stored.itemCounts || Object.keys(stored.itemCounts).length !== countKeys.length ||
      countKeys.some(key => !Number.isSafeInteger(stored.itemCounts[key]) || stored.itemCounts[key]! < 0) ||
      !Number.isSafeInteger(stored.byteCount) || stored.byteCount < 1 || stored.byteCount > maximumGroupBackupBytes ||
      groupD1Encoder.encode(JSON.stringify(backup.payload)).byteLength !== stored.byteCount) {
    throw new FieldsLifecycleError('backup-invalid', 'field group backup manifest is malformed')
  }
  const payload = await parseFieldsBackupPayload(backup.payload)
  const [group] = payload.groupDefinitions ?? []
  const references = (pins: Readonly<Record<string, number>>, document?: FieldStorageValue) =>
    Object.hasOwn(pins, groupKey) || Object.hasOwn(pins, `group:${groupKey}`) || objectMentionsGroup(document ?? null, groupKey)
  if (!group?.revision || group.key !== groupKey || payload.groupDefinitions?.length !== 1 || payload.optionsDefinitions || payload.blockDefinitions ||
      (payload.values?.length ?? 0) !== stored.itemCounts.entities || (payload.revisions?.length ?? 0) !== stored.itemCounts.revisions ||
      (payload.blockDocuments?.length ?? 0) + (payload.reusableBlocks?.length ?? 0) !== stored.itemCounts.documents ||
      (payload.values ?? []).some(item => item.groupKey !== groupKey) ||
      (payload.revisions ?? []).some(item => !references(item.definitionVersions, item.blockDocument)) ||
      [...(payload.blockDocuments ?? []), ...(payload.reusableBlocks ?? [])].some(item => !references(item.definitionVersions, item.document))) {
    throw new FieldsLifecycleError('backup-invalid', 'backup lacks the complete requested field group corpus')
  }
  const { policyVersion } = await assertDefinitionMigration(context, backupPayloadEntityTypes(payload))
  const refs = new Map<string, EntityRef>()
  for (const item of [...(payload.values ?? []), ...(payload.revisions ?? []), ...(payload.blockDocuments ?? [])]) {
    refs.set(restoreTargetKey(item.ref), item.ref)
  }
  for (const item of payload.reusableBlocks ?? []) refs.set(restoreTargetKey({ entityType: 'reusableBlock', entityId: item.id }), { entityType: 'reusableBlock', entityId: item.id })
  for (const ref of refs.values()) await assertFieldsAuthorized(context, 'write', ref)
  const original = await resolveFieldDefinitionVersion(db, groupKey, group.revision)
  if (await canonicalFieldGroupHash(group.definition) !== original.canonicalHash) {
    throw new FieldsLifecycleError('backup-invalid', 'backed-up field group definition does not match its retained revision')
  }
  const manifest: FieldsBackupManifest = Object.freeze({ id: backupId, immutable: true, byteCount: stored.byteCount,
    scopeHash: backupString(stored.scopeHash, 'scopeHash'), corpusVersion: backupString(stored.corpusVersion, 'corpusVersion'),
    corpusHash: backupString(stored.corpusHash, 'corpusHash'), itemCounts: Object.freeze(Object.fromEntries(countKeys.map(key => [key, stored.itemCounts[key]!]))),
  })
  return { current, group, payload, manifest, authorized, policyVersion }
}

async function groupRestoreDestinationD1(db: FieldsLifecycleReader, source: Awaited<ReturnType<typeof readGroupRestoreSource>>) {
  const key = source.group.key
  await assertD1GroupMigrationCorpus(db, key)
  const values = JSON.stringify((source.payload.values ?? []).map(({ ref }) => [ref.entityType, ref.entityId]))
  const documents = JSON.stringify((source.payload.blockDocuments ?? []).map(({ ref }) => [ref.entityType, ref.entityId]))
  const history = JSON.stringify((source.payload.revisions ?? []).map(({ id }) => id))
  const reusable = JSON.stringify((source.payload.reusableBlocks ?? []).map(({ id }) => id))
  const [state] = await lifecycleExecute(db, sql`SELECT
    NOT EXISTS (SELECT 1 FROM field_value_nodes WHERE group_key=${key} AND (entity_type,entity_id) IN ${backupRefs(values)}) AND
    NOT EXISTS (SELECT 1 FROM field_block_documents WHERE (entity_type,entity_id) IN ${backupRefs(documents)}) AND
    NOT EXISTS (SELECT 1 FROM field_revisions WHERE id IN ${backupIds(history)}) AND
    NOT EXISTS (SELECT 1 FROM field_reusable_blocks WHERE id IN ${backupIds(reusable)}) AS safe`)
  if (!lifecycleBool(state?.safe)) throw new FieldsLifecycleError('corpus-drift', 'field group backup destination contains newer data')
  return fieldsRequestHash({ current: source.current, manifest: source.manifest, targets: { values, documents, history, reusable } })
}

async function groupRestoreDataD1(db: FieldsLifecycleReader, payload: FieldsBackupPayload, context: FieldsContext,
  principalId: string): Promise<readonly SQL[]> {
  const blocks = await import('./blocks.js')
  const saved = new Map((payload.reusableBlocks ?? []).map(row => [row.id, row]))
  const stored = blocks.createReusableBlockResolver(db)
  const reusable: import('./blocks.js').ReusableBlockResolver = {
    async resolve(id, ctx) {
      const item = saved.get(id)
      if (!item) return stored.resolve(id, ctx)
      if (item.deletedAt) return null
      const document = blocks.parseBlockDocument(JSON.stringify(item.document), blocks.DEFAULT_BLOCK_POLICY)
      return { document, version: 1 }
    },
  }
  const documents = payload.blockDocuments ?? [], reusableRows = payload.reusableBlocks ?? []
  const registry = documents.length || reusableRows.length || payload.revisions?.some(row => row.blockDocument !== undefined)
    ? await blocks.resolveFieldBlocks(db) : undefined
  const validateDocument = async (value: FieldStorageValue) => {
    const document = blocks.parseBlockDocument(JSON.stringify(value), blocks.DEFAULT_BLOCK_POLICY)
    await blocks.validateBlockDocument(document, registry!, reusable, context, blocks.DEFAULT_BLOCK_POLICY)
  }
  for (const item of [...documents, ...reusableRows]) {
    await requireRestoredDefinitionVersions(db, item.definitionVersions)
    await validateDocument(item.document)
  }
  const writes = [...await backupRestoreDataD1(db, payload, context, { validateDocument })]
  const now = new Date().toISOString()
  if (documents.length) writes.push(insertBackupRestoreRows('field_block_documents',
    ['entity_type','entity_id','version','document','definition_versions','parent_revision_id','updated_by','updated_at'],
    documents.map(item => [item.ref.entityType, item.ref.entityId, 1, JSON.stringify(item.document), JSON.stringify(item.definitionVersions), item.parentRevisionId, principalId, now])))
  if (reusableRows.length) writes.push(insertBackupRestoreRows('field_reusable_blocks',
    ['id','version','document','definition_versions','deleted_at','updated_by','updated_at'],
    reusableRows.map(item => [item.id, 1, JSON.stringify(item.document), JSON.stringify(item.definitionVersions), item.deletedAt ?? null, principalId, now])))
  return writes
}

/** Preview a same-site restore for a complete Field group purge backup. */
export async function previewFieldGroupBackupRestoreD1(db: Pick<D1Client, 'execute'>, groupKey: string, backupId: string,
  context: FieldsContext, input: D1FieldGroupBackupRestoreSource): Promise<Omit<FieldsBackupRestoreResult, 'operationId'>> {
  const source = await readGroupRestoreSource(db, groupKey, backupId, context, input)
  const destinationCorpusHash = await groupRestoreDestinationD1(db, source)
  return Object.freeze({ manifestId: backupId, destinationCorpusHash, restoredCounts: restoredPayloadCounts(source.payload) })
}

/** Prepare a complete Field group restore for one host-owned native batch. */
export async function prepareRestoreFieldGroupBackupD1(db: Pick<D1Client, 'execute' | 'prepare'>, groupKey: string, backupId: string,
  destinationCorpusHash: string, context: FieldsContext, input: D1FieldGroupBackupRestoreInput): Promise<D1PreparedContribution<FieldsBackupRestoreResult>> {
  const operationId = backupString(input.operationId, 'operationId', 256)
  if (!/^[a-f0-9]{64}$/.test(destinationCorpusHash)) throw new FieldsLifecycleError('validation', 'invalid field group restore destination hash')
  const { reader, verifyBackup, contribute } = observeBackupRestoreD1(db)
  const source = await readGroupRestoreSource(reader, groupKey, backupId, context, { ...input, readBackup: verifyBackup(input.readBackup) })
  const { current, group, manifest, payload, authorized, policyVersion } = source
  const kind = 'fields:d1-restore-field-group-backup'
  const requestHash = await fieldsRequestHash({ groupKey, manifest, payload, destinationCorpusHash })
  const restoredCounts = restoredPayloadCounts(payload)
  const result = Object.freeze({ operationId, manifestId: backupId, destinationCorpusHash, restoredCounts })
  const prepare = Object.freeze({ prepare: db.prepare.bind(db) })
  const authority = await input.prepareAuthority(prepare, groupKey, policyVersion)
  if (!Array.isArray(authority) || !authority.length) throw new FieldsLifecycleError('capability-unavailable', 'field group restore requires prepared authority')
  const canonicalHash = await canonicalFieldGroupHash(group.definition)
  const receipt = await readFieldsReceipt(reader, operationId)
  if (receipt) {
    assertReceiptReplay(receipt, { kind, context: authorized, requestHash })
    const stored = lifecycleRecord(receipt.result, 'field group restore receipt')
    if (!Number.isSafeInteger(stored.revision) || Number(stored.revision) < 1 || await fieldsRequestHash(stored.result) !== await fieldsRequestHash(result) ||
        (await resolveFieldDefinitionVersion(reader, groupKey, Number(stored.revision))).canonicalHash !== canonicalHash) {
      throw new FieldsLifecycleError('integrity', 'committed field group restore receipt is unavailable')
    }
    return contribute(result, authority, [])
  }
  if (await groupRestoreDestinationD1(reader, source) !== destinationCorpusHash) throw new FieldsLifecycleError('corpus-drift', 'field group restore destination changed')
  const revision = Number(current.currentRevision) + 1, version = Number(current.version) + 1
  if (!Number.isSafeInteger(revision) || !Number.isSafeInteger(version)) throw new FieldsLifecycleError('validation', 'field group capacity reached')
  const now = new Date().toISOString(), definition = JSON.stringify(group.definition)
  const immutable = sql`INSERT INTO field_definition_versions (group_key,revision,canonical_hash,definition,origin,created_at)
    VALUES (${groupKey},${revision},${canonicalHash},${definition},'db',${now})`
  const update = sql`UPDATE field_group_definitions SET origin='db',version=${version},active=${group.definition.active},current_revision=${revision},
    canonical_hash=${canonicalHash},definition=${definition},shadowed_db_version=NULL,host_session_id=NULL,updated_at=${now}
    WHERE key=${groupKey} AND version=${current.version}`
  const data = await groupRestoreDataD1(reader, payload, context, authorized.principal.id)
  const event: FieldsBackupRestoreEvent = Object.freeze({ kind: 'backupRestored', operationId, principalId: authorized.principal.id,
    authorizationPolicyVersion: policyVersion, manifest, destinationCorpusHash, restoredCounts })
  const [audit, outbox] = await Promise.all([input.prepareAudit(prepare, event), input.prepareOutbox(prepare, event)])
  if (!Array.isArray(audit) || !audit.length || !Array.isArray(outbox) || !outbox.length) {
    throw new FieldsLifecycleError('capability-unavailable', 'field group restore requires prepared audit and outbox')
  }
  const record = fieldsReceiptWrite({ operationId, kind, context: authorized, requestHash, result: freezeStorage({ result, revision }) })
  return contribute(result, authority, [immutable, update, d1AssertPreviousChanges(1).getSQL(), ...data, record], [...audit, ...outbox])
}

export async function restoreFieldsBackup(
  tx: FieldsTransaction,
  manifest: FieldsBackupManifest,
  destinationCorpusHash: string,
  operationId: string,
  context: FieldsContext,
  effects: FieldsDestructiveEffects,
  backups: FieldsBackupStore,
): Promise<FieldsBackupRestoreResult> {
  assertActiveFieldsTransaction(tx)
  const authorized = await assertFieldsAuthorized(context, 'manageDefinitions', { entityType: 'fields-definition', entityId: manifest.id })
  let verified: FieldsBackupManifest
  try {
    verified = await backups.verify(tx, manifest.id, manifest.scopeHash, manifest.corpusVersion, manifest.corpusHash, manifest.itemCounts)
  } catch {
    throw new FieldsLifecycleError('backup-invalid', 'backup manifest verification failed')
  }
  if (!manifestsEqual(manifest, verified)) throw new FieldsLifecycleError('backup-invalid', 'backup manifest identity changed')
  let snapshot: FieldsBackupSnapshot
  try { snapshot = await backups.read(tx, verified) }
  catch { throw new FieldsLifecycleError('backup-invalid', 'backup payload could not be read') }
  if (!snapshot || !manifestsEqual(snapshot.manifest, verified)) throw new FieldsLifecycleError('backup-invalid', 'backup payload manifest does not match verified manifest')
  const payload = await parseFieldsBackupPayload(snapshot.payload)
  const entityTypes = backupPayloadEntityTypes(payload)
  const migration = await assertDefinitionMigration(context, entityTypes)
  const requestHash = await fieldsRequestHash({ manifestId: manifest.id, destinationCorpusHash })
  const replay = await readFieldsReceipt(tx, operationId)
  if (replay) {
    assertReceiptReplay(replay, { kind: 'fields:restore-backup', context: authorized, requestHash })
    const result = lifecycleRecord(replay.result, 'backup restore receipt')
    if (result.operationId !== operationId || result.manifestId !== manifest.id || result.destinationCorpusHash !== destinationCorpusHash) throw new FieldsLifecycleError('integrity', 'backup restore receipt is malformed')
    const restoredCounts = lifecycleRecord(result.restoredCounts, 'backup restore counts'), counts: Record<string,number> = {}
    for (const [key,value] of Object.entries(restoredCounts)) { const number=Number(value); if(!Number.isSafeInteger(number)||number<0) throw new FieldsLifecycleError('integrity','backup restore receipt count is invalid'); counts[key]=number }
    return Object.freeze({ operationId, manifestId: manifest.id, destinationCorpusHash, restoredCounts: Object.freeze(counts) })
  }
  const actualDestinationHash = await fieldsBackupDestinationHash(tx,payload)
  if (actualDestinationHash !== destinationCorpusHash) throw new FieldsLifecycleError('corpus-drift', 'backup restore destination changed')

  // Authorize every parent entity before the first state mutation.
  const refs = new Map<string,EntityRef>()
  for (const item of payload.values ?? []) refs.set(restoreTargetKey(item.ref),item.ref)
  for (const item of payload.blockDocuments ?? []) refs.set(restoreTargetKey(item.ref),item.ref)
  for (const item of payload.revisions ?? []) refs.set(restoreTargetKey(item.ref),item.ref)
  for (const ref of refs.values()) await assertFieldsAuthorized(context, 'write', ref)
  for (const item of payload.reusableBlocks ?? []) await assertFieldsAuthorized(context,'write',{entityType:'reusableBlock',entityId:item.id})

  // Validate dependency identities before mutation using the destination plus payload definitions.
  const currentGroupRows = await finalGroupRows(tx)
  const availableGroups = new Set(currentGroupRows.filter((row)=>lifecycleBool(row.active)).map((row)=>row.key))
  for (const item of payload.groupDefinitions ?? []) availableGroups.add(item.key)
  const currentBlockRows = await lifecycleExecute<Record<string,unknown>>(tx,sql`SELECT key,active FROM field_block_definitions`)
  const availableBlocks = new Set(currentBlockRows.filter((row)=>lifecycleBool(row.active)).map((row)=>String(row.key)))
  for (const item of payload.blockDefinitions ?? []) availableBlocks.add(item.key)
  for (const item of payload.blockDefinitions ?? []) {
    for (const groupKey of item.definition.fieldGroupKeys) if(!availableGroups.has(groupKey)) throw new FieldsLifecycleError('backup-invalid',`backup block ${item.key} references missing field group ${groupKey}`)
    for (const parent of item.definition.parent ?? []) if(!availableBlocks.has(parent)) throw new FieldsLifecycleError('backup-invalid',`backup block ${item.key} references missing parent ${parent}`)
    for (const ancestor of item.definition.ancestor ?? []) if(!availableBlocks.has(ancestor)) throw new FieldsLifecycleError('backup-invalid',`backup block ${item.key} references missing ancestor ${ancestor}`)
  }
  const currentOptionsRows = await lifecycleExecute<Record<string,unknown>>(tx,sql`SELECT key FROM field_options_definitions WHERE active=true`), availableOptions = new Set(currentOptionsRows.map((row)=>String(row.key)))
  for (const item of payload.optionsDefinitions ?? []) availableOptions.add(item.key)
  for (const item of payload.optionsDefinitions ?? []) if(item.definition.parentKey&&!availableOptions.has(item.definition.parentKey)) throw new FieldsLifecycleError('backup-invalid',`backup options page ${item.key} references missing parent ${item.definition.parentKey}`)

  const groupRevisions = new Map<string,number>(), blockRevisions = new Map<string,number>()
  for (const item of payload.groupDefinitions ?? []) {
    if (item.revision !== undefined && (await resolveFieldDefinitionVersion(tx,item.key,item.revision)).canonicalHash !== await canonicalFieldGroupHash(item.definition)) {
      throw new FieldsLifecycleError('backup-invalid', 'backed-up field group definition does not match its retained revision')
    }
    const existing=await finalGroupRow(tx,item.key),canonicalHash=await canonicalFieldGroupHash(item.definition),revision=existing?Number(existing.currentRevision)+1:1,version=existing?Number(existing.version)+1:1,now=new Date().toISOString()
    await tx.execute(sql`INSERT INTO field_definition_versions (group_key,revision,canonical_hash,definition,origin,created_at) VALUES (${item.key},${revision},${canonicalHash},${JSON.stringify(item.definition)},'db',${now})`)
    if(existing) await tx.execute(sql`UPDATE field_group_definitions SET origin='db',version=${version},active=${item.definition.active},current_revision=${revision},canonical_hash=${canonicalHash},definition=${JSON.stringify(item.definition)},shadowed_db_version=NULL,updated_at=${now} WHERE key=${item.key}`)
    else await tx.execute(sql`INSERT INTO field_group_definitions (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at) VALUES (${item.key},'db',1,${item.definition.active},1,${canonicalHash},${JSON.stringify(item.definition)},${now},${now})`)
    if (item.revision === undefined) groupRevisions.set(item.key,revision)
  }

  const optionsModule = await import('./options.js')
  for (const item of payload.optionsDefinitions ?? []) {
    const definition=optionsModule.__optionsLifecycleInternals.normalizeOptionsPage(item.definition),canonicalHash=await fieldsRequestHash(definition),current=await optionsModule.__optionsLifecycleInternals.readDbPage(tx,item.key),revision=current?Number(current.row.currentRevision)+1:1,version=current?Number(current.row.version)+1:1,now=new Date().toISOString()
    await tx.execute(sql`INSERT INTO field_options_definition_versions (options_key,revision,canonical_hash,definition,origin,created_at) VALUES (${item.key},${revision},${canonicalHash},${JSON.stringify(definition)},'db',${now})`)
    if(current) await tx.execute(sql`UPDATE field_options_definitions SET origin='db',version=${version},active=${item.active},current_revision=${revision},canonical_hash=${canonicalHash},definition=${JSON.stringify(definition)},shadowed_db_version=NULL,updated_at=${now} WHERE key=${item.key}`)
    else await tx.execute(sql`INSERT INTO field_options_definitions (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at) VALUES (${item.key},'db',1,${item.active},1,${canonicalHash},${JSON.stringify(definition)},${now},${now})`)
  }

  const blocksModule = await import('./blocks.js')
  for (const item of payload.blockDefinitions ?? []) {
    const definition=blocksModule.__fieldBlockLifecycleInternals.normalizeDefinition(item.definition),canonicalHash=await fieldsRequestHash(definition),current=await blocksModule.__fieldBlockLifecycleInternals.readCurrentBlock(tx,item.key),revision=current?Number(current.row.currentRevision)+1:1,version=current?Number(current.row.version)+1:1,now=new Date().toISOString()
    await tx.execute(sql`INSERT INTO field_block_definition_versions (block_key,revision,canonical_hash,definition,origin,created_at) VALUES (${item.key},${revision},${canonicalHash},${JSON.stringify(definition)},'db',${now})`)
    if(current) await tx.execute(sql`UPDATE field_block_definitions SET origin='db',version=${version},active=${item.active},current_revision=${revision},canonical_hash=${canonicalHash},definition=${JSON.stringify(definition)},shadowed_db_version=NULL,updated_at=${now} WHERE key=${item.key}`)
    else await tx.execute(sql`INSERT INTO field_block_definitions (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at) VALUES (${item.key},'db',1,${item.active},1,${canonicalHash},${JSON.stringify(definition)},${now},${now})`)
    blockRevisions.set(item.key,revision)
  }

  for (const item of payload.values ?? []) {
    const restoredRevision = groupRevisions.get(item.groupKey) ?? item.definitionRevision
    const definition = groupRevisions.has(item.groupKey)
      ? (payload.groupDefinitions ?? []).find((candidate)=>candidate.key===item.groupKey)?.definition
      : (await resolveFieldDefinitionVersion(tx,item.groupKey,item.definitionRevision)).definition
    if(!definition) throw new FieldsLifecycleError('backup-invalid',`backup value references missing field group ${item.groupKey}`)
    await writeRestoredValueSnapshot(tx,item,definition,restoredRevision,context)
  }

  const remappedReusable = new Map<string,{document: import('./blocks.js').BlockDocument;version:number}>()
  for (const item of payload.reusableBlocks ?? []) {
    const document = remapBlockDocument(item.document,groupRevisions,blockRevisions) as import('./blocks.js').BlockDocument
    remappedReusable.set(item.id,{document,version:1})
  }
  const persistedReusableResolver=blocksModule.createReusableBlockResolver(tx)
  const deletedReusable = new Set((payload.reusableBlocks ?? []).filter(item => item.deletedAt).map(item => item.id))
  const reusableResolver: import('./blocks.js').ReusableBlockResolver={resolve:async(id:string,ctx:FieldsContext)=>deletedReusable.has(id)?null:remappedReusable.get(id)??persistedReusableResolver.resolve(id,ctx)}
  const registry=await blocksModule.resolveFieldBlocks(tx)

  for (const item of payload.blockDocuments ?? []) {
    const document=remapBlockDocument(item.document,groupRevisions,blockRevisions) as import('./blocks.js').BlockDocument
    const validated=await blocksModule.validateBlockDocument(document,registry,reusableResolver,context,blocksModule.DEFAULT_BLOCK_POLICY)
    const versions=remapDefinitionVersions(item.definitionVersions,groupRevisions,blockRevisions)
    const current=await lifecycleExecute<Record<string,unknown>>(tx,sql`SELECT version FROM field_block_documents WHERE entity_type=${item.ref.entityType} AND entity_id=${item.ref.entityId} LIMIT 1`),version=Number(current[0]?.version??0)+1,now=new Date().toISOString()
    await tx.execute(sql`INSERT INTO field_block_documents (entity_type,entity_id,version,document,definition_versions,parent_revision_id,updated_by,updated_at) VALUES (${item.ref.entityType},${item.ref.entityId},${version},${blocksModule.serializeBlockDocument(validated)},${JSON.stringify(versions)},${item.parentRevisionId},${authorized.principal.id},${now}) ON CONFLICT (entity_type,entity_id) DO UPDATE SET version=EXCLUDED.version,document=EXCLUDED.document,definition_versions=EXCLUDED.definition_versions,parent_revision_id=EXCLUDED.parent_revision_id,updated_by=EXCLUDED.updated_by,updated_at=EXCLUDED.updated_at`)
  }
  for (const item of payload.reusableBlocks ?? []) {
    const document=remappedReusable.get(item.id)!.document
    const validated=await blocksModule.validateBlockDocument(document,registry,reusableResolver,context,blocksModule.DEFAULT_BLOCK_POLICY)
    const versions=remapDefinitionVersions(item.definitionVersions,groupRevisions,blockRevisions)
    const current=await lifecycleExecute<Record<string,unknown>>(tx,sql`SELECT version FROM field_reusable_blocks WHERE id=${item.id} LIMIT 1`),version=Number(current[0]?.version??0)+1,now=new Date().toISOString()
    await tx.execute(sql`INSERT INTO field_reusable_blocks (id,version,document,definition_versions,deleted_at,updated_by,updated_at) VALUES (${item.id},${version},${blocksModule.serializeBlockDocument(validated)},${JSON.stringify(versions)},${item.deletedAt ?? null},${authorized.principal.id},${now}) ON CONFLICT (id) DO UPDATE SET version=EXCLUDED.version,document=EXCLUDED.document,definition_versions=EXCLUDED.definition_versions,deleted_at=EXCLUDED.deleted_at,updated_by=EXCLUDED.updated_by,updated_at=EXCLUDED.updated_at`)
  }

  for (const item of payload.revisions ?? []) {
    if ((await lifecycleExecute<Record<string,unknown>>(tx,sql`SELECT id FROM field_revisions WHERE id=${item.id} LIMIT 1`)).length>0) throw new FieldsLifecycleError('corpus-drift',`backup revision ${item.id} already exists at destination`)
    const versions=remapDefinitionVersions(item.definitionVersions,groupRevisions,blockRevisions)
    await requireRestoredDefinitionVersions(tx,versions)
    const blockDocument=item.blockDocument===undefined?null:remapBlockDocument(item.blockDocument,groupRevisions,blockRevisions)
    if(blockDocument!==null){
      await blocksModule.validateBlockDocument(blockDocument as import('./blocks.js').BlockDocument,registry,reusableResolver,context,blocksModule.DEFAULT_BLOCK_POLICY)
    }
    await tx.execute(sql`INSERT INTO field_revisions (id,entity_type,entity_id,parent_revision_id,parent_autosave_id,kind,retention_class,definition_versions,"values",block_document,created_at,created_by,source_version) VALUES (${item.id},${item.ref.entityType},${item.ref.entityId},${item.parentRevisionId},${item.parentAutosaveId??null},${item.kind},${item.retentionClass??null},${JSON.stringify(versions)},${JSON.stringify(item.values)},${blockDocument===null?null:JSON.stringify(blockDocument)},${item.createdAt},${item.createdBy},${item.sourceVersion})`)
  }

  const restoredCounts=restoredPayloadCounts(payload)
  const result:FieldsBackupRestoreResult=Object.freeze({operationId,manifestId:manifest.id,destinationCorpusHash,restoredCounts})
  const event:FieldsBackupRestoreEvent=Object.freeze({kind:'backupRestored',operationId,principalId:authorized.principal.id,authorizationPolicyVersion:migration.policyVersion,manifest:verified,destinationCorpusHash,restoredCounts})
  await effects.audit.record(tx,event)
  await effects.outbox.enqueue(tx,event)
  await writeFieldsReceipt(tx,{operationId,kind:'fields:restore-backup',context:authorized,requestHash,result:freezeStorage(result,'restore result')})
  return result
}
