import { sql, type SQLWrapper } from 'drizzle-orm'
import type { TransactionIdentity } from '@openprim/db'
import { d1AssertPreviousChanges, type D1BatchItem, type D1Client, type D1PreparedContribution } from '@openprim/db/sqlite/d1'
import { fieldsImportSessionIsVisible as blockSessionIsVisible, resolveFieldDefinitionVersion } from './definitions.js'
import {
  assertActiveFieldsTransaction,
  assertDefinitionMigration,
  assertFieldsAuthorized,
  assertReceiptReplay,
  authorizedFieldsContext,
  fieldsReceiptWrite,
  fieldsRequestHash,
  principalScope,
  readFieldsReceipt,
  observeBackupRestoreD1,
  backupRestoreDataD1,
  insertBackupRestoreRows,
  parseFieldsBackupPayload,
  requireRestoredDefinitionVersions,
  restoredPayloadCounts,
  verifyFieldsBackupManifest,
  verifyFieldsBackup,
  writeFieldsReceipt,
  FieldsLifecycleError,
  type FieldsBackupManifest,
  type FieldsBackupBlockDefinitionSnapshot,
  type FieldsBackupPayload,
  type FieldsBackupRestoreEvent,
  type FieldsBackupRestoreResult,
  type FieldsBackupSnapshot,
  type FieldsBackupVerificationInput,
  type FieldsDestructiveDependencies,
  type FieldsDestructiveEvent,
} from './definition-lifecycle.js'
import type { EntityRef } from './model.js'
import { parseFieldDefinitionVersion, type FieldBlockDefinitionSnapshot, type FieldDefinitionVersion, type FieldGroup, type FieldStorageValue, type FieldsTransaction } from './schema.js'
import { assertReadOnlyBlocks } from './read-only.js'
import { createFieldTypeRegistry, type AuthorizedFieldsContext, type FieldsContext } from './types.js'
import { validateFieldValue, type FieldValueMap } from './values.js'
import type { FieldsReader, FieldsValueVersion } from './options.js'

export type BlockAttributeValue = string | number | boolean | null | readonly BlockAttributeValue[]
export interface BlockFieldGroupValue { readonly groupKey: string; readonly definitionRevision: number; readonly values: FieldValueMap }
export interface InlineBlockNode {
  readonly kind: 'inline'
  readonly id: string
  readonly type: string
  readonly blockDefinitionRevision: number
  readonly fieldGroups: readonly BlockFieldGroupValue[]
  readonly attributes?: Readonly<Record<string, BlockAttributeValue>>
  readonly children?: readonly BlockNode[]
}
export interface ReusableBlockNode { readonly kind: 'reusable'; readonly id: string; readonly reusableId: string }
export type BlockNode = InlineBlockNode | ReusableBlockNode
export interface BlockDocument { readonly version: 1; readonly roots: readonly BlockNode[] }
export interface FieldBlockDefinition extends Omit<FieldBlockDefinitionSnapshot, 'template'> { readonly template?: readonly BlockNode[] }
export interface CodeFieldBlock extends FieldBlockDefinition { readonly origin: 'code' }
export interface ResolvedFieldBlock extends FieldBlockDefinition {
  readonly origin: 'code' | 'db'
  readonly version: number
  readonly active: boolean
  readonly shadowedDbVersion?: number
}
export interface FieldBlockDefinitionVersion {
  readonly blockKey: string
  readonly revision: number
  readonly canonicalHash: string
  readonly definition: FieldBlockDefinition
  readonly createdAt: Date
  readonly origin: 'code' | 'db' | 'import'
}
export interface FieldBlockDefinitionResolver { resolve(blockKey: string, revision: number): Promise<FieldBlockDefinitionVersion | null> }
export interface ResolvedFieldBlockRegistry {
  readonly version: string
  readonly blocks: ReadonlyMap<string, ResolvedFieldBlock>
  readonly currentRevisions: ReadonlyMap<string, number>
  readonly definitions: FieldBlockDefinitionResolver
}
export interface FieldBlockDefinitionImpact {
  readonly token: string
  readonly blockKey: string
  readonly expectedVersion: number
  readonly authorizationPolicyVersion: string
  readonly documentCorpusVersion: string
  readonly documentCorpusHash: string
  readonly affectedDocuments: number
  readonly affectedDefinitionVersions: number
  readonly incompatibilities: readonly string[]
}
export type FieldBlockDefinitionPatch = Partial<Omit<FieldBlockDefinition, 'key'>>
export interface D1FieldBlockDefinitionAuthority {
  readonly definition: FieldBlockDefinition
  readonly entityTypes: readonly string[]
  readonly policyVersion?: string
}
export interface D1FieldBlockCreateInput {
  readonly codeBlocks?: readonly CodeFieldBlock[]
  readonly operationId: string
  prepareAuthority(db: Pick<D1Client, 'prepare'>, blockKey: string, evidence: D1FieldBlockDefinitionAuthority):
    readonly D1BatchItem[] | Promise<readonly D1BatchItem[]>
}
export interface D1FieldBlockChangeInput extends Omit<D1FieldBlockCreateInput, 'operationId'> {
  readonly purgeEffects?: {
    prepareBackup(db: Pick<D1Client, 'prepare'>, input: FieldsBackupVerificationInput & {
      readonly blockKey: string; readonly payload: FieldsBackupPayload
    }): Promise<{ readonly manifest: FieldsBackupManifest; readonly items: readonly D1BatchItem[] }>
    prepareAudit(db: Pick<D1Client, 'prepare'>, event: FieldsDestructiveEvent): readonly D1BatchItem[] | Promise<readonly D1BatchItem[]>
    prepareOutbox(db: Pick<D1Client, 'prepare'>, event: FieldsDestructiveEvent): readonly D1BatchItem[] | Promise<readonly D1BatchItem[]>
  }
}
export interface D1FieldBlockBackupRestoreSource {
  readonly codeBlocks?: readonly CodeFieldBlock[]
  readBackup(db: Pick<D1Client, 'execute'>, blockKey: string, backupId: string): Promise<FieldsBackupSnapshot>
}
export interface D1FieldBlockBackupRestoreInput extends D1FieldBlockBackupRestoreSource {
  readonly operationId: string
  prepareAuthority(db: Pick<D1Client, 'prepare'>, blockKey: string, policyVersion: string): readonly D1BatchItem[] | Promise<readonly D1BatchItem[]>
  prepareAudit(db: Pick<D1Client, 'prepare'>, event: FieldsBackupRestoreEvent): readonly D1BatchItem[] | Promise<readonly D1BatchItem[]>
  prepareOutbox(db: Pick<D1Client, 'prepare'>, event: FieldsBackupRestoreEvent): readonly D1BatchItem[] | Promise<readonly D1BatchItem[]>
}
export type FieldBlockChangeStrategy =
  | { readonly kind: 'reject' }
  | { readonly kind: 'retainUnknown' }
  | { readonly kind: 'mapDefinition'; readonly replacementKey: string }
  | { readonly kind: 'purgeWithBackup'; readonly backupId: string }
export interface BlockPolicy { readonly maxBytes: number; readonly maxNodes: number; readonly maxDepth: number; readonly maxChildren: number; readonly maxAttributeBytes: number; readonly allowUnknownPreserved?: boolean }
export interface ReusableBlockResolver { resolve(id: string, context: FieldsContext): Promise<{ document: BlockDocument; version: number } | null> }
export interface BlockRenderer<R> { render(node: ValidatedInlineBlockNode, definition: FieldBlockDefinitionVersion, context: FieldsContext): Promise<R> | R }
export interface CurrentBlockDocument { readonly ref: EntityRef; readonly document: BlockDocument; readonly version: FieldsValueVersion; readonly definitionVersions: Readonly<Record<string, number>> }
export interface BlockDocumentMutationOptions { readonly expectedVersion: FieldsValueVersion; readonly operationId: string; readonly expectedTransactionIdentity: TransactionIdentity; readonly parentRevisionId: string }
export interface D1BlockDocumentMutationOptions extends Omit<BlockDocumentMutationOptions, 'expectedTransactionIdentity'> {
  /** Prove current authority, validation inputs, and the parent revision inside the host-owned batch. */
  readonly prepareEvidence: (db: Pick<D1Client, 'prepare'>) => readonly D1BatchItem[]
}
export const EMPTY_BLOCK_DOCUMENT_VERSION: FieldsValueVersion = '0'

const validatedBlockNodeBrand: unique symbol = Symbol('validatedBlockNode') as never
const validatedBlockDocumentBrand: unique symbol = Symbol('validatedBlockDocument') as never
const validatedRegistryVersion: unique symbol = Symbol('validatedRegistryVersion') as never
export interface ValidatedInlineBlockNode extends Omit<InlineBlockNode, 'children'> { readonly children?: readonly ValidatedBlockNode[]; readonly [validatedBlockNodeBrand]: true }
export interface ValidatedReusableBlockNode extends ReusableBlockNode { readonly [validatedBlockNodeBrand]: true }
export type ValidatedBlockNode = ValidatedInlineBlockNode | ValidatedReusableBlockNode
export interface ValidatedBlockDocument extends Omit<BlockDocument, 'roots'> { readonly roots: readonly ValidatedBlockNode[]; readonly [validatedBlockDocumentBrand]: true; readonly [validatedRegistryVersion]: string }

interface CurrentBlockRow extends Record<string, unknown> {
  key: string; origin: 'code' | 'db' | 'import'; version: number | string; active: boolean | number; currentRevision: number | string
  canonicalHash: string; definition: unknown; shadowedDbVersion: number | string | null
}
interface BlockVersionRow extends Record<string, unknown> { blockKey: string; revision: number | string; canonicalHash: string; definition: unknown; createdAt: Date | string; origin: 'code' | 'db' | 'import' }
interface GroupCurrentRow extends Record<string, unknown> { key: string; currentRevision: number | string; active: boolean | number }
interface DocumentRow extends Record<string, unknown> { entityType: string; entityId: string; version: number | string; document: unknown; definitionVersions: unknown; parentRevisionId: string; updatedBy: string; updatedAt: Date | string }

function rowsOf<Row extends Record<string, unknown>>(value: unknown): readonly Row[] {
  if (Array.isArray(value)) return value as Row[]
  if (typeof value === 'object' && value !== null && Array.isArray((value as { rows?: unknown }).rows)) return (value as { rows: Row[] }).rows
  throw new FieldsLifecycleError('integrity', 'database adapter returned an invalid row result')
}
async function executeRows<Row extends Record<string, unknown>>(db: FieldsReader, query: SQLWrapper): Promise<readonly Row[]> { return rowsOf<Row>(await db.execute(query)) }
function parseJson(value: unknown, field: string): unknown { if (typeof value !== 'string') return value; try { return JSON.parse(value) as unknown } catch { throw new FieldsLifecycleError('integrity', `${field} contains invalid JSON`) } }
function object(value: unknown, field: string): Record<string, unknown> { if (typeof value !== 'object' || value === null || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) throw new FieldsLifecycleError('validation', 'must be a plain object', field); return value as Record<string, unknown> }
function string(value: unknown, field: string, max = 4096): string { if (typeof value !== 'string' || value.length === 0 || value.length > max) throw new FieldsLifecycleError('validation', 'must be a bounded non-empty string', field); return value }
function key(value: unknown, field: string): string { const result = string(value, field, 128); if (!/^[a-z][a-z0-9_-]*$/.test(result)) throw new FieldsLifecycleError('validation', 'must be a normalized key', field); return result }
function positiveInt(value: unknown, field: string): number { const result = Number(value); if (!Number.isSafeInteger(result) || result < 1) throw new FieldsLifecycleError('validation', 'must be a positive safe integer', field); return result }
function bool(value: unknown): boolean { return value === true || value === 1 }
function uniqueStrings(value: unknown, field: string, maxItems = 128): readonly string[] {
  if (!Array.isArray(value) || value.length > maxItems) throw new FieldsLifecycleError('validation', 'must be a bounded array', field)
  const result = value.map((item, index) => string(item, `${field}.${index}`, 256))
  if (new Set(result).size !== result.length) throw new FieldsLifecycleError('validation', 'must not contain duplicates', field)
  return Object.freeze(result)
}
function jsonValue(value: unknown, field: string, depth = 0, budget = { nodes: 0, bytes: 0 }): FieldStorageValue {
  if (depth > 20 || ++budget.nodes > 5000) throw new FieldsLifecycleError('validation', 'exceeds structural bounds', field)
  if (value === null || typeof value === 'boolean') return value
  if (typeof value === 'number') { if (!Number.isFinite(value)) throw new FieldsLifecycleError('validation', 'contains non-finite number', field); budget.bytes += 8; return value }
  if (typeof value === 'string') { budget.bytes += new TextEncoder().encode(value).byteLength; if (budget.bytes > 1024 * 1024) throw new FieldsLifecycleError('validation', 'exceeds byte bound', field); return value }
  if (Array.isArray(value)) return Object.freeze(value.map((item, index) => jsonValue(item, `${field}.${index}`, depth + 1, budget)))
  const source = object(value, field), output: Record<string, FieldStorageValue> = {}
  for (const name of Object.keys(source).sort()) { if (name === '__proto__' || name === 'prototype' || name === 'constructor') throw new FieldsLifecycleError('validation', 'contains forbidden key', `${field}.${name}`); output[name] = jsonValue(source[name], `${field}.${name}`, depth + 1, budget) }
  return Object.freeze(output)
}

function parseAttributes(value: unknown, policy: BlockPolicy, field: string): Readonly<Record<string, BlockAttributeValue>> | undefined {
  if (value === undefined) return undefined
  const source = object(value, field), output: Record<string, BlockAttributeValue> = {}
  let bytes = 0
  const parse = (input: unknown, path: string, depth = 0): BlockAttributeValue => {
    if (depth > 8) throw new FieldsLifecycleError('validation', 'attribute exceeds maximum depth', path)
    if (input === null || typeof input === 'boolean') return input
    if (typeof input === 'number') { if (!Number.isFinite(input)) throw new FieldsLifecycleError('validation', 'attribute contains non-finite number', path); bytes += 8; return input }
    if (typeof input === 'string') { bytes += new TextEncoder().encode(input).byteLength; if (bytes > policy.maxAttributeBytes) throw new FieldsLifecycleError('validation', 'attributes exceed byte limit', field); return input }
    if (Array.isArray(input)) return Object.freeze(input.map((item, index) => parse(item, `${path}.${index}`, depth + 1)))
    throw new FieldsLifecycleError('validation', 'block attributes permit only primitive trees', path)
  }
  for (const name of Object.keys(source).sort()) output[name] = parse(source[name], `${field}.${name}`)
  return Object.freeze(output)
}
function parseFieldGroups(value: unknown, field: string): readonly BlockFieldGroupValue[] {
  if (!Array.isArray(value) || value.length > 128) throw new FieldsLifecycleError('validation', 'must be a bounded array', field)
  const seen = new Set<string>(), output: BlockFieldGroupValue[] = []
  for (let index = 0; index < value.length; index++) {
    const row = object(value[index], `${field}.${index}`), allowed = new Set(['groupKey','definitionRevision','values'])
    for (const name of Object.keys(row)) if (!allowed.has(name)) throw new FieldsLifecycleError('validation', 'unknown block field-group property', `${field}.${index}.${name}`)
    const groupKey = key(row.groupKey, `${field}.${index}.groupKey`)
    if (seen.has(groupKey)) throw new FieldsLifecycleError('validation', 'duplicate field group', `${field}.${index}.groupKey`)
    seen.add(groupKey)
    const values = jsonValue(row.values, `${field}.${index}.values`) as unknown as FieldValueMap
    output.push(Object.freeze({ groupKey, definitionRevision: positiveInt(row.definitionRevision, `${field}.${index}.definitionRevision`), values }))
  }
  return Object.freeze(output)
}
function parseNode(value: unknown, policy: BlockPolicy, field: string, depth = 0): BlockNode {
  if (depth > policy.maxDepth) throw new FieldsLifecycleError('validation', 'block document exceeds maximum depth', field)
  const row = object(value, field), kind = row.kind
  if (kind === 'reusable') {
    const allowed = new Set(['kind','id','reusableId']); for (const name of Object.keys(row)) if (!allowed.has(name)) throw new FieldsLifecycleError('validation', 'unknown reusable node property', `${field}.${name}`)
    return Object.freeze({ kind: 'reusable', id: string(row.id, `${field}.id`, 256), reusableId: string(row.reusableId, `${field}.reusableId`, 256) })
  }
  if (kind !== 'inline') throw new FieldsLifecycleError('validation', 'node kind must be inline or reusable', `${field}.kind`)
  const allowed = new Set(['kind','id','type','blockDefinitionRevision','fieldGroups','attributes','children']); for (const name of Object.keys(row)) if (!allowed.has(name)) throw new FieldsLifecycleError('validation', 'unknown inline node property', `${field}.${name}`)
  const children = row.children === undefined ? undefined : (() => { if (!Array.isArray(row.children) || row.children.length > policy.maxChildren) throw new FieldsLifecycleError('validation', 'children exceed maximum size', `${field}.children`); return Object.freeze(row.children.map((child, index) => parseNode(child, policy, `${field}.children.${index}`, depth + 1))) })()
  return Object.freeze({ kind: 'inline', id: string(row.id, `${field}.id`, 256), type: key(row.type, `${field}.type`), blockDefinitionRevision: positiveInt(row.blockDefinitionRevision, `${field}.blockDefinitionRevision`), fieldGroups: parseFieldGroups(row.fieldGroups, `${field}.fieldGroups`), ...(row.attributes === undefined ? {} : { attributes: parseAttributes(row.attributes, policy, `${field}.attributes`)! }), ...(children === undefined ? {} : { children }) })
}
function normalizeDocument(input: unknown, policy: BlockPolicy): BlockDocument {
  const source = object(input, 'document'), allowed = new Set(['version','roots']); for (const name of Object.keys(source)) if (!allowed.has(name)) throw new FieldsLifecycleError('validation', 'unknown block document property', `document.${name}`)
  if (source.version !== 1) throw new FieldsLifecycleError('validation', 'block document version must be 1', 'document.version')
  if (!Array.isArray(source.roots) || source.roots.length > policy.maxChildren) throw new FieldsLifecycleError('validation', 'roots exceed maximum size', 'document.roots')
  return Object.freeze({ version: 1, roots: Object.freeze(source.roots.map((node, index) => parseNode(node, policy, `document.roots.${index}`))) })
}

function normalizeDefinition(input: FieldBlockDefinition): FieldBlockDefinition {
  const blockKey = key(input.key, 'key')
  const title = string(input.title, 'title')
  const fieldGroupKeys = uniqueStrings(input.fieldGroupKeys, 'fieldGroupKeys').map((item, index) => key(item, `fieldGroupKeys.${index}`))
  if (fieldGroupKeys.length === 0) throw new FieldsLifecycleError('validation', 'block must reference at least one field group', 'fieldGroupKeys')
  const keywords = input.keywords === undefined ? undefined : uniqueStrings(input.keywords, 'keywords', 64)
  const align = input.align === undefined ? undefined : (() => {
    if (!Array.isArray(input.align) || input.align.length > 5) throw new FieldsLifecycleError('validation', 'align must be bounded', 'align')
    const allowed = new Set(['left','center','right','wide','full'])
    const output = input.align.map((item, index) => {
      if (!allowed.has(item)) throw new FieldsLifecycleError('validation', 'invalid alignment', `align.${index}`)
      return item
    })
    if (new Set(output).size !== output.length) throw new FieldsLifecycleError('validation', 'align must not contain duplicates', 'align')
    return Object.freeze(output)
  })()
  if (input.mode !== undefined && !['preview','edit','auto'].includes(input.mode)) throw new FieldsLifecycleError('validation', 'invalid block mode', 'mode')
  if (input.templateLock !== undefined && input.templateLock !== false && !['insert','all','contentOnly'].includes(input.templateLock)) throw new FieldsLifecycleError('validation', 'invalid template lock', 'templateLock')
  const supports = input.supports === undefined ? undefined : (() => {
    const source = object(input.supports, 'supports')
    const allowed = new Set(['anchor','className','multiple','reusable','innerBlocks','jsx'])
    const out: Record<string, boolean> = {}
    for (const name of Object.keys(source)) {
      if (!allowed.has(name)) throw new FieldsLifecycleError('validation', 'unknown supports flag', `supports.${name}`)
      if (typeof source[name] !== 'boolean') throw new FieldsLifecycleError('validation', 'supports flag must be boolean', `supports.${name}`)
      out[name] = source[name] as boolean
    }
    return Object.freeze(out)
  })()
  const parent = input.parent === undefined ? undefined : uniqueStrings(input.parent, 'parent', 64).map((item, index) => key(item, `parent.${index}`))
  const ancestor = input.ancestor === undefined ? undefined : uniqueStrings(input.ancestor, 'ancestor', 64).map((item, index) => key(item, `ancestor.${index}`))
  const templatePolicy: BlockPolicy = Object.freeze({ maxBytes: 256 * 1024, maxNodes: 1000, maxDepth: 12, maxChildren: 128, maxAttributeBytes: 64 * 1024, allowUnknownPreserved: false })
  const template = input.template === undefined ? undefined : normalizeDocument({ version: 1, roots: input.template }, templatePolicy).roots
  return Object.freeze({
    key: blockKey,
    title,
    ...(input.description === undefined ? {} : { description: string(input.description, 'description') }),
    ...(input.category === undefined ? {} : { category: string(input.category, 'category', 256) }),
    ...(input.icon === undefined ? {} : { icon: string(input.icon, 'icon', 512) }),
    ...(keywords === undefined ? {} : { keywords }),
    fieldGroupKeys: Object.freeze(fieldGroupKeys),
    ...(input.mode === undefined ? {} : { mode: input.mode }),
    ...(align === undefined ? {} : { align }),
    ...(supports === undefined ? {} : { supports }),
    ...(parent === undefined ? {} : { parent: Object.freeze(parent) }),
    ...(ancestor === undefined ? {} : { ancestor: Object.freeze(ancestor) }),
    ...(template === undefined ? {} : { template }),
    ...(input.templateLock === undefined ? {} : { templateLock: input.templateLock }),
  })
}
function parseDefinition(value: unknown): FieldBlockDefinition {
  const raw = parseJson(value, 'block definition')
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new FieldsLifecycleError('integrity', 'block definition is malformed')
  return normalizeDefinition(raw as unknown as FieldBlockDefinition)
}
function resolvedCurrent(row: CurrentBlockRow): ResolvedFieldBlock {
  const definition = parseDefinition(row.definition)
  if (definition.key !== row.key) throw new FieldsLifecycleError('integrity', 'block definition key does not match persisted key')
  return Object.freeze({ ...definition, origin: row.origin === 'code' ? 'code' : 'db', version: Number(row.version), active: bool(row.active), ...(row.shadowedDbVersion === null ? {} : { shadowedDbVersion: Number(row.shadowedDbVersion) }) })
}
async function readCurrentRows(db: FieldsReader): Promise<readonly CurrentBlockRow[]> {
  return executeRows<CurrentBlockRow>(db, sql`SELECT key, origin, version, active, current_revision AS "currentRevision", canonical_hash AS "canonicalHash", definition, shadowed_db_version AS "shadowedDbVersion"
    FROM field_block_definitions b WHERE ${blockSessionIsVisible(sql`b.host_session_id`)} ORDER BY key`)
}
async function readBlockVersion(db: FieldsReader, blockKey: string, revision: number): Promise<FieldBlockDefinitionVersion | null> {
  const rows = await executeRows<BlockVersionRow>(db, sql`SELECT block_key AS "blockKey", revision, canonical_hash AS "canonicalHash", definition, created_at AS "createdAt", origin
    FROM field_block_definition_versions v WHERE block_key = ${blockKey} AND revision = ${revision}
      AND ${blockSessionIsVisible(sql`v.host_session_id`)} LIMIT 1`)
  return rows[0] ? await parseBlockVersionRow(rows[0]) : null
}
async function parseBlockVersionRow(row: BlockVersionRow): Promise<FieldBlockDefinitionVersion> {
  const definition = parseDefinition(row.definition)
  const canonicalHash = await fieldsRequestHash(definition)
  if (definition.key !== row.blockKey || canonicalHash !== row.canonicalHash) throw new FieldsLifecycleError('integrity', 'pinned block definition is corrupt')
  const createdAt = row.createdAt instanceof Date ? new Date(row.createdAt) : new Date(row.createdAt)
  if (Number.isNaN(createdAt.getTime())) throw new FieldsLifecycleError('integrity', 'pinned block definition timestamp is invalid')
  return Object.freeze({ blockKey: row.blockKey, revision: Number(row.revision), canonicalHash, definition, createdAt, origin: row.origin })
}

function mergeCurrent(rows: readonly CurrentBlockRow[], codeBlocks: readonly CodeFieldBlock[]) {
  const blocks = new Map<string, ResolvedFieldBlock>()
  const rowByKey = new Map(rows.map((row) => [row.key, row]))
  const currentRevisions = new Map(rows.map((row) => [row.key, positiveInt(Number(row.currentRevision), 'currentRevision')]))
  const codeRevisions = new Map<string, FieldBlockDefinitionVersion>()
  for (const row of rows) blocks.set(row.key, resolvedCurrent(row))
  const seen = new Set<string>()
  for (const raw of codeBlocks) {
    const definition = normalizeDefinition(raw)
    if (seen.has(definition.key)) throw new FieldsLifecycleError('validation', 'duplicate code block key', definition.key)
    seen.add(definition.key)
    const previousRow = rowByKey.get(definition.key)
    const previous = previousRow ? resolvedCurrent(previousRow) : undefined
    const revision = previousRow?.origin === 'code' ? Number(previousRow.currentRevision) : 1
    currentRevisions.set(definition.key, revision)
    blocks.set(definition.key, Object.freeze({
      ...definition,
      origin: 'code',
      version: previous?.version ?? 1,
      active: true,
      ...(previous?.origin === 'db' ? { shadowedDbVersion: previous.version } : previous?.shadowedDbVersion === undefined ? {} : { shadowedDbVersion: previous.shadowedDbVersion }),
    }))
    codeRevisions.set(`${definition.key}@${revision}`, Object.freeze({ blockKey: definition.key, revision, canonicalHash: '', definition, createdAt: new Date(0), origin: 'code' }))
  }
  return { blocks, codeRevisions, currentRevisions }
}
function templateTypes(nodes: readonly BlockNode[] | undefined, out = new Set<string>()): Set<string> {
  for (const node of nodes ?? []) if (node.kind === 'inline') { out.add(node.type); templateTypes(node.children, out) }
  return out
}
function validateDefinitionGraph(blocks: ReadonlyMap<string, ResolvedFieldBlock>): void {
  for (const block of blocks.values()) {
    for (const parent of block.parent ?? []) if (!blocks.has(parent)) throw new FieldsLifecycleError('validation', 'block parent references missing definition', `${block.key}.parent`)
    for (const ancestor of block.ancestor ?? []) if (!blocks.has(ancestor)) throw new FieldsLifecycleError('validation', 'block ancestor references missing definition', `${block.key}.ancestor`)
    for (const type of templateTypes(block.template)) if (!blocks.has(type)) throw new FieldsLifecycleError('validation', 'block template references missing definition', `${block.key}.template`)
  }
  const visiting = new Set<string>(), visited = new Set<string>()
  const visit = (blockKey: string) => {
    if (visiting.has(blockKey)) throw new FieldsLifecycleError('validation', 'block templates form a recursive cycle', blockKey)
    if (visited.has(blockKey)) return
    visiting.add(blockKey)
    for (const child of templateTypes(blocks.get(blockKey)?.template)) visit(child)
    visiting.delete(blockKey)
    visited.add(blockKey)
  }
  for (const blockKey of blocks.keys()) visit(blockKey)
}
export function defineFieldBlock(definition: FieldBlockDefinition): CodeFieldBlock { return Object.freeze({ ...normalizeDefinition(definition), origin: 'code' }) }
export async function resolveFieldBlocks(db: FieldsReader, input: { codeBlocks?: readonly CodeFieldBlock[] } = {}): Promise<ResolvedFieldBlockRegistry> {
  return resolveFieldBlockRows(db, await readCurrentRows(db), input.codeBlocks ?? [])
}

async function resolveFieldBlockRows(db: FieldsReader, rows: readonly CurrentBlockRow[], codeBlocks: readonly CodeFieldBlock[]): Promise<ResolvedFieldBlockRegistry> {
  const merged = mergeCurrent(rows, codeBlocks)
  validateDefinitionGraph(merged.blocks)
  const snapshot = [...merged.blocks.values()].map((block) => ({ ...block })).sort((a, b) => a.key.localeCompare(b.key))
  const version = await fieldsRequestHash(snapshot)
  const registry: ResolvedFieldBlockRegistry = Object.freeze({
    version,
    blocks: new Map([...merged.blocks.entries()].sort(([left], [right]) => left.localeCompare(right))),
    currentRevisions: merged.currentRevisions,
    definitions: Object.freeze({
      resolve: async (blockKey: string, revision: number) => {
        const persisted = await readBlockVersion(db, blockKey, revision)
        if (persisted) return persisted
        const code = merged.codeRevisions.get(`${blockKey}@${revision}`)
        return code ? Object.freeze({ ...code, canonicalHash: await fieldsRequestHash(code.definition) }) : null
      },
    }),
  })
  return attachRegistryReader(registry, db)
}

function validateDefinitionTemplate(definition: FieldBlockDefinition, registry: ResolvedFieldBlockRegistry, context: FieldsContext) {
  if (!definition.template) return
  return validateBlockDocument({ version: 1, roots: definition.template }, registry, { resolve: async () => null }, context, DEFAULT_BLOCK_POLICY)
}
async function readCurrentBlock(db: FieldsReader, blockKey: string): Promise<{ row: CurrentBlockRow; block: ResolvedFieldBlock } | null> {
  const rows = await executeRows<CurrentBlockRow>(db, sql`SELECT key, origin, version, active, current_revision AS "currentRevision", canonical_hash AS "canonicalHash", definition, shadowed_db_version AS "shadowedDbVersion" FROM field_block_definitions WHERE key = ${blockKey} LIMIT 1`)
  return rows[0] ? { row: rows[0], block: resolvedCurrent(rows[0]) } : null
}
async function assertGroupDependencies(db: FieldsReader, definition: FieldBlockDefinition): Promise<void> {
  const rows = await executeRows<GroupCurrentRow>(db, sql`SELECT key, current_revision AS "currentRevision", active FROM field_group_definitions WHERE key IN (${sql.join(definition.fieldGroupKeys.map((groupKey) => sql`${groupKey}`), sql`, `)}) ORDER BY key`)
  const active = new Set(rows.filter((row) => bool(row.active)).map((row) => row.key))
  for (const groupKey of definition.fieldGroupKeys) if (!active.has(groupKey)) throw new FieldsLifecycleError('validation', 'block references missing or inactive field group', groupKey)
}
function definitionRef(blockKey: string): EntityRef { return Object.freeze({ entityType: 'fields-block-definition', entityId: blockKey }) }

function insertBlockDefinition(definition: FieldBlockDefinition, canonicalHash: string, now: string) {
  return sql`INSERT INTO field_block_definitions (key, origin, version, active, current_revision, canonical_hash, definition, created_at, updated_at)
    VALUES (${definition.key}, 'db', 1, true, 1, ${canonicalHash}, ${JSON.stringify(definition)}, ${now}, ${now})`
}

function insertBlockVersion(definition: FieldBlockDefinition, revision: number, canonicalHash: string, now: string) {
  return sql`INSERT INTO field_block_definition_versions (block_key, revision, canonical_hash, definition, origin, created_at)
    VALUES (${definition.key}, ${revision}, ${canonicalHash}, ${JSON.stringify(definition)}, 'db', ${now})`
}

export async function createFieldBlock(tx: FieldsTransaction, definition: FieldBlockDefinition, context: FieldsContext, input: { codeBlocks?: readonly CodeFieldBlock[]; operationId: string }): Promise<ResolvedFieldBlock> {
  assertActiveFieldsTransaction(tx)
  const normalized = normalizeDefinition(definition)
  const authorized = await assertFieldsAuthorized(context, 'manageDefinitions', definitionRef(normalized.key))
  if ((input.codeBlocks ?? []).some((block) => block.key === normalized.key)) throw new FieldsLifecycleError('validation', 'effective block key is owned by code', normalized.key)
  await assertGroupDependencies(tx, normalized)
  const canonicalHash = await fieldsRequestHash(normalized)
  const requestHash = await fieldsRequestHash({ kind: 'create-field-block', canonicalHash, codeKeys: (input.codeBlocks ?? []).map((block) => block.key).sort() })
  const replay = await readFieldsReceipt(tx, input.operationId)
  if (replay) {
    assertReceiptReplay(replay, { kind: 'fields:create-field-block', context: authorized, requestHash })
    const current = await readCurrentBlock(tx, normalized.key)
    if (!current) throw new FieldsLifecycleError('integrity', 'committed block receipt has no definition')
    return current.block
  }
  const currentRows = await readCurrentRows(tx)
  if (currentRows.some((row) => row.key === normalized.key)) throw new FieldsLifecycleError('validation', 'block key already exists', normalized.key)
  const candidateRow: CurrentBlockRow = { key: normalized.key, origin: 'db', version: 1, active: true, currentRevision: 1, canonicalHash, definition: normalized, shadowedDbVersion: null }
  const merged = mergeCurrent([...currentRows, candidateRow], input.codeBlocks ?? [])
  validateDefinitionGraph(merged.blocks)
  const now = new Date().toISOString()
  await tx.execute(insertBlockDefinition(normalized, canonicalHash, now))
  await tx.execute(insertBlockVersion(normalized, 1, canonicalHash, now))
  if (normalized.template) {
    const registry = await resolveFieldBlocks(tx, { codeBlocks: input.codeBlocks })
    await validateDefinitionTemplate(normalized, registry, context)
  }
  const result: ResolvedFieldBlock = Object.freeze({ ...normalized, origin: 'db', version: 1, active: true })
  await writeFieldsReceipt(tx, { operationId: input.operationId, kind: 'fields:create-field-block', context: authorized, requestHash, result: Object.freeze({ key: normalized.key, version: 1 }) })
  return result
}

type D1BlockDb = Pick<D1Client, 'execute' | 'prepare'>
type D1BlockReader = Pick<D1BlockDb, 'execute'>
const blockEvidenceLimit = 900_000
const blockDefinitionProperties = new Set(['key', 'title', 'description', 'category', 'icon', 'keywords', 'fieldGroupKeys',
  'mode', 'align', 'supports', 'parent', 'ancestor', 'template', 'templateLock'])

function assertBlockDefinitionProperties(value: unknown, field: 'definition' | 'patch') {
  for (const name of Object.keys(object(value, field))) {
    if (!blockDefinitionProperties.has(name) || (field === 'patch' && name === 'key')) {
      throw new FieldsLifecycleError('validation', 'block property is unknown or immutable', name)
    }
  }
}

async function readBlockEvidenceD1(db: D1BlockReader, query: SQLWrapper, field: string) {
  const [row] = await db.execute<{ snapshot: string | null; oversize: number }>(sql`SELECT
    CASE WHEN length(CAST(evidence AS BLOB)) <= ${blockEvidenceLimit} THEN evidence ELSE NULL END AS snapshot,
    COALESCE(length(CAST(evidence AS BLOB)) > ${blockEvidenceLimit}, 0) AS oversize FROM (SELECT ${query} AS evidence)`)
  if (row?.oversize === 1) throw new FieldsLifecycleError('validation', 'block evidence exceeds D1 preparation capacity', field)
  return row?.snapshot ?? null
}

interface BlockD1Evidence { readonly snapshot: string | null; readonly matches: SQLWrapper }

function blockD1Evidence(query: SQLWrapper, snapshot: string | null): BlockD1Evidence {
  return { snapshot, matches: snapshot === null ? sql`${query} IS NULL` : sql`${query} = ${snapshot}` }
}

const blockDefinitionJson = sql`json_object('key', b.key, 'origin', b.origin, 'version', b.version, 'active', b.active,
  'currentRevision', b.current_revision, 'canonicalHash', b.canonical_hash, 'definition', b.definition,
  'shadowedDbVersion', b.shadowed_db_version, 'hostSessionId', b.host_session_id)`
const blockRegistryJson = sql`(SELECT json_group_array(${blockDefinitionJson}) FROM
  (SELECT * FROM field_block_definitions b WHERE ${blockSessionIsVisible(sql`b.host_session_id`)} ORDER BY b.key) b)`

async function readBlockRegistryEvidenceD1(db: D1BlockReader) {
  const snapshot = await readBlockEvidenceD1(db, blockRegistryJson, 'registry')
  if (!snapshot) throw new FieldsLifecycleError('integrity', 'block registry evidence is unavailable')
  return { rows: parseJson(snapshot, 'block registry') as CurrentBlockRow[], ...blockD1Evidence(blockRegistryJson, snapshot) }
}

async function readCurrentBlockD1(db: D1BlockReader, blockKey: string) {
  const query = sql`(SELECT ${blockDefinitionJson} FROM field_block_definitions b
    WHERE b.key = ${blockKey} AND ${blockSessionIsVisible(sql`b.host_session_id`)})`
  const snapshot = await readBlockEvidenceD1(db, query, 'definition')
  if (!snapshot) return null
  const row = parseJson(snapshot, 'block current evidence') as CurrentBlockRow
  const block = resolvedCurrent(row)
  if (block.origin === 'code') throw new FieldsLifecycleError('validation', 'effective block key is owned by code', blockKey)
  return { row, block, ...blockD1Evidence(query, snapshot) }
}

async function blockVersionEvidenceD1(db: D1BlockReader, blockKey: string, revision: number) {
  const query = sql`(SELECT json_object('blockKey', v.block_key, 'revision', v.revision, 'canonicalHash', v.canonical_hash,
    'definition', v.definition, 'createdAt', v.created_at, 'origin', v.origin, 'hostSessionId', v.host_session_id)
    FROM field_block_definition_versions v WHERE v.block_key = ${blockKey} AND v.revision = ${revision}
      AND ${blockSessionIsVisible(sql`v.host_session_id`)})`
  const snapshot = await readBlockEvidenceD1(db, query, 'block revision')
  const version = snapshot ? await parseBlockVersionRow(parseJson(snapshot, 'block revision evidence') as BlockVersionRow) : null
  return { version, ...blockD1Evidence(query, snapshot) }
}

async function fieldVersionEvidenceD1(db: D1BlockReader, groupKey: string, revision: number) {
  const query = sql`(SELECT json_object('groupKey', v.group_key, 'revision', v.revision, 'canonicalHash', v.canonical_hash,
    'definition', v.definition, 'createdAt', v.created_at, 'origin', v.origin, 'hostSessionId', v.host_session_id)
    FROM field_definition_versions v WHERE v.group_key = ${groupKey} AND v.revision = ${revision}
      AND ${blockSessionIsVisible(sql`v.host_session_id`)})`
  const snapshot = await readBlockEvidenceD1(db, query, 'field revision')
  if (!snapshot) throw new FieldsLifecycleError('integrity', 'pinned field definition is unavailable', groupKey)
  const { hostSessionId: _hostSessionId, ...row } = parseJson(snapshot, 'field revision evidence') as Record<string, unknown>
  const version = await parseFieldDefinitionVersion({ ...row, definition: parseJson(row.definition, 'field revision') })
  return { version, ...blockD1Evidence(query, snapshot) }
}

async function currentBlockVersionEvidenceD1(db: D1BlockReader, row: CurrentBlockRow) {
  const revision = positiveInt(row.currentRevision, 'currentRevision')
  const immutable = await blockVersionEvidenceD1(db, row.key, revision)
  if (immutable.version?.canonicalHash !== row.canonicalHash || await fieldsRequestHash(parseDefinition(row.definition)) !== row.canonicalHash) {
    throw new FieldsLifecycleError('integrity', 'current block definition does not match its immutable revision', row.key)
  }
  return { ...immutable, revision }
}

async function blockGroupDependencyEvidenceD1(db: D1BlockReader, definition: FieldBlockDefinition) {
  const query = sql`(SELECT json_group_array(json_object('key', g.key, 'currentRevision', g.current_revision,
    'canonicalHash', g.canonical_hash, 'hostSessionId', g.host_session_id)) FROM
    (SELECT * FROM field_group_definitions g WHERE g.active = 1 AND g.key IN (SELECT value FROM json_each(${JSON.stringify(definition.fieldGroupKeys)}))
      AND ${blockSessionIsVisible(sql`g.host_session_id`)} ORDER BY g.key) g)`
  const snapshot = await readBlockEvidenceD1(db, query, 'field group dependencies')
  const rows = parseJson(snapshot, 'block group evidence') as { key: string }[]
  const matched = new Set(rows.map(row => row.key))
  for (const groupKey of definition.fieldGroupKeys) if (!matched.has(groupKey)) {
    throw new FieldsLifecycleError('validation', 'block references missing or inactive field group', groupKey)
  }
  return blockD1Evidence(query, snapshot)
}

async function verifyBlockTemplateD1(db: D1BlockReader, definition: FieldBlockDefinition,
  merged: ReturnType<typeof mergeCurrent>, context: FieldsContext): Promise<readonly BlockD1Evidence[]> {
  if (!definition.template) return []
  const evidence: BlockD1Evidence[] = []
  const blockVersions = new Map<string, FieldBlockDefinitionVersion | null>()
  const fieldVersions = new Map<string, FieldDefinitionVersion>()
  const registry: ResolvedFieldBlockRegistry = Object.freeze({
    version: await fieldsRequestHash([...merged.blocks.values()].sort((a, b) => a.key.localeCompare(b.key))),
    blocks: merged.blocks,
    currentRevisions: merged.currentRevisions,
    definitions: Object.freeze({
      async resolve(blockKey: string, revision: number) {
        const identity = `${blockKey}@${revision}`
        if (blockVersions.has(identity)) return blockVersions.get(identity) ?? null
        const retained = await blockVersionEvidenceD1(db, blockKey, revision)
        evidence.push(retained)
        const code = merged.codeRevisions.get(identity)
        const version = retained.version ?? (code ? Object.freeze({ ...code, canonicalHash: await fieldsRequestHash(code.definition) }) : null)
        blockVersions.set(identity, version)
        return version
      },
    }),
  })
  registryFieldResolvers.set(registry, async (groupKey, revision) => {
    const identity = `${groupKey}@${revision}`
    const cached = fieldVersions.get(identity)
    if (cached) return cached
    const retained = await fieldVersionEvidenceD1(db, groupKey, revision)
    evidence.push(retained)
    fieldVersions.set(identity, retained.version)
    return retained.version
  })
  await validateDefinitionTemplate(definition, registry, context)
  return evidence
}

async function blockCandidateEvidenceD1(db: D1BlockReader, rows: readonly CurrentBlockRow[], candidate: CurrentBlockRow,
  context: FieldsContext, codeBlocks: readonly CodeFieldBlock[]): Promise<readonly BlockD1Evidence[]> {
  const prospective = [...rows.filter(row => row.key !== candidate.key), candidate]
  if (new TextEncoder().encode(JSON.stringify(prospective)).byteLength > blockEvidenceLimit) {
    throw new FieldsLifecycleError('validation', 'block registry exceeds D1 preparation capacity')
  }
  const merged = mergeCurrent(prospective, codeBlocks)
  validateDefinitionGraph(merged.blocks)
  const definition = parseDefinition(candidate.definition)
  const groups = await blockGroupDependencyEvidenceD1(db, definition)
  return [groups, ...await verifyBlockTemplateD1(db, definition, merged, context)]
}

interface D1BlockDefinitionCommand {
  readonly operationId: string
  readonly kind: 'fields:d1-create-field-block' | 'fields:d1-apply-field-block-change'
  readonly requestHash: string
  readonly authorized: AuthorizedFieldsContext
  readonly authority: readonly D1BatchItem[]
}

async function blockAuthorityD1(db: D1BlockDb, blockKey: string, input: Pick<D1FieldBlockCreateInput, 'prepareAuthority'>,
  evidence: D1FieldBlockDefinitionAuthority): Promise<readonly D1BatchItem[]> {
  const items = await input.prepareAuthority?.(Object.freeze({ prepare: db.prepare.bind(db) }), blockKey, Object.freeze(evidence))
  if (!Array.isArray(items) || items.length < 1 || items.length > 42) {
    throw new FieldsLifecycleError('capability-unavailable', 'D1 block definitions require bounded prepared authority')
  }
  return Object.freeze([...items])
}

function normalizeBlockCodeSources(codeBlocks: readonly CodeFieldBlock[] | undefined, blockKey: string) {
  const code = Object.freeze((codeBlocks ?? []).map(defineFieldBlock))
  if (code.some(block => block.key === blockKey)) throw new FieldsLifecycleError('validation', 'effective block key is owned by code', blockKey)
  return code
}

async function readBlockDefinitionReceiptD1(db: D1BlockDb, operationId: string) {
  const [receipt] = await db.execute<{ kind: string; principalScope: string; requestHash: string; result: string; createdAt: string }>(sql`
    SELECT kind, principal_scope AS principalScope, request_hash AS requestHash, result, created_at AS createdAt
    FROM fields_operation_receipts WHERE operation_id = ${operationId}`)
  return receipt
}

function blockDefinitionReceiptWriteD1(db: D1BlockDb, command: D1BlockDefinitionCommand, block: ResolvedFieldBlock,
  revision: number, canonicalHash: string) {
  const { operationId, kind, authorized: context, requestHash } = command
  return db.prepare(fieldsReceiptWrite({ operationId, kind, context, requestHash, result: {
    key: block.key, version: block.version, revision, canonicalHash, active: block.active, shadowedDbVersion: block.shadowedDbVersion ?? null,
  } }))
}

function prepareBlockEvidenceD1(db: D1BlockDb, matches: SQLWrapper) {
  return db.prepare(sql`SELECT CASE WHEN ${matches} THEN 1 ELSE json_extract('block definition evidence changed', '$') END`)
}

function noBlockDefinitionReceipt(operationId: string) {
  return sql`NOT EXISTS (SELECT 1 FROM fields_operation_receipts WHERE operation_id = ${operationId})`
}

async function prepareBlockDefinitionReplayD1(db: D1BlockDb, blockKey: string, command: D1BlockDefinitionCommand,
  current: Awaited<ReturnType<typeof readCurrentBlockD1>>, receipt: NonNullable<Awaited<ReturnType<typeof readBlockDefinitionReceiptD1>>>):
  Promise<D1PreparedContribution<ResolvedFieldBlock>> {
  const { operationId, kind, requestHash, authorized, authority } = command
  assertReceiptReplay(receipt, { kind, requestHash, context: authorized })
  const evidence = parseJson(receipt.result, 'block receipt')
  if (!current || typeof evidence !== 'object' || evidence === null || Array.isArray(evidence)) {
    throw new FieldsLifecycleError('integrity', 'committed block receipt is unavailable')
  }
  const recorded = evidence as Record<string, unknown>
  const version = positiveInt(recorded.version, 'receipt.version')
  const revision = positiveInt(recorded.revision, 'receipt.revision')
  const { active, canonicalHash, shadowedDbVersion } = recorded
  if (Object.keys(recorded).length !== 6 || recorded.key !== blockKey || typeof canonicalHash !== 'string' || typeof active !== 'boolean' ||
      (shadowedDbVersion !== null && (typeof shadowedDbVersion !== 'number' || !Number.isSafeInteger(shadowedDbVersion) || shadowedDbVersion < 1))) {
    throw new FieldsLifecycleError('integrity', 'committed block receipt is malformed')
  }
  const latest = await currentBlockVersionEvidenceD1(db, current.row)
  const recordedVersion = revision === latest.revision ? latest : await blockVersionEvidenceD1(db, blockKey, revision)
  if (recordedVersion.version?.canonicalHash !== canonicalHash) throw new FieldsLifecycleError('integrity', 'recorded block revision is unavailable')
  const receiptEvidence = sql`EXISTS (SELECT 1 FROM fields_operation_receipts
    WHERE operation_id = ${operationId} AND kind = ${kind} AND principal_scope = ${principalScope(authorized)}
      AND request_hash = ${requestHash} AND result = ${receipt.result} AND created_at = ${receipt.createdAt})`
  const guard = prepareBlockEvidenceD1(db, sql`${current.matches} AND ${receiptEvidence}`)
  const pins = [latest.matches, ...(recordedVersion === latest ? [] : [recordedVersion.matches])].map(matches => prepareBlockEvidenceD1(db, matches))
  const result: ResolvedFieldBlock = Object.freeze({ ...recordedVersion.version.definition, origin: 'db', version, active,
    ...(shadowedDbVersion === null ? {} : { shadowedDbVersion }) })
  return Object.freeze({ items: Object.freeze([guard, ...pins, ...authority] as const), result })
}

/** Prepare an authorized Block definition creation for a host-owned D1 batch. */
export async function prepareCreateFieldBlockD1(db: D1BlockDb, definition: FieldBlockDefinition, context: FieldsContext,
  input: D1FieldBlockCreateInput): Promise<D1PreparedContribution<ResolvedFieldBlock>> {
  assertBlockDefinitionProperties(definition, 'definition')
  const normalized = normalizeDefinition(definition)
  const { key: blockKey } = normalized
  const operationId = string(input.operationId, 'operationId', 256)
  const authorized = await assertFieldsAuthorized(context, 'manageDefinitions', definitionRef(blockKey))
  const code = normalizeBlockCodeSources(input.codeBlocks, blockKey)
  const authority = await blockAuthorityD1(db, blockKey, input, { definition: normalized, entityTypes: Object.freeze([]) })
  const canonicalHash = await fieldsRequestHash(normalized)
  const command = { operationId, kind: 'fields:d1-create-field-block' as const, requestHash: canonicalHash, authorized, authority }
  const current = await readCurrentBlockD1(db, blockKey)
  const receipt = await readBlockDefinitionReceiptD1(db, operationId)
  if (receipt) return prepareBlockDefinitionReplayD1(db, blockKey, command, current, receipt)
  if (current) throw new FieldsLifecycleError('validation', 'block key already exists', blockKey)

  const registry = await readBlockRegistryEvidenceD1(db)
  if (registry.rows.some(row => row.key === blockKey)) throw new FieldsLifecycleError('validation', 'block key already exists', blockKey)
  const candidate: CurrentBlockRow = { key: blockKey, origin: 'db', version: 1, active: 1, currentRevision: 1,
    canonicalHash, definition: JSON.stringify(normalized), shadowedDbVersion: null, hostSessionId: null }
  const dependencies = await blockCandidateEvidenceD1(db, registry.rows, candidate, context, code)
  const guard = prepareBlockEvidenceD1(db, sql`${registry.matches} AND ${noBlockDefinitionReceipt(operationId)}
    AND NOT EXISTS (SELECT 1 FROM field_block_definitions WHERE key = ${blockKey})`)
  const evidence = dependencies.map(({ matches }) => prepareBlockEvidenceD1(db, matches))
  const now = new Date().toISOString()
  const result = resolvedCurrent(candidate)
  const write = db.prepare(insertBlockDefinition(normalized, canonicalHash, now))
  const immutable = db.prepare(insertBlockVersion(normalized, 1, canonicalHash, now))
  const record = blockDefinitionReceiptWriteD1(db, command, result, 1, canonicalHash)
  const items = Object.freeze([guard, ...evidence, ...authority, write, immutable, record] as const)
  if (items.length > 900) throw new FieldsLifecycleError('capability-unavailable', 'block creation exceeds D1 batch capacity')
  return Object.freeze({ items, result })
}

export const DEFAULT_BLOCK_POLICY: BlockPolicy = Object.freeze({ maxBytes: 1024 * 1024, maxNodes: 2000, maxDepth: 16, maxChildren: 256, maxAttributeBytes: 64 * 1024, allowUnknownPreserved: false })
function validatePolicy(policy: BlockPolicy): void {
  for (const [name, value, max] of [
    ['maxBytes', policy.maxBytes, 16 * 1024 * 1024],
    ['maxNodes', policy.maxNodes, 100_000],
    ['maxDepth', policy.maxDepth, 128],
    ['maxChildren', policy.maxChildren, 10_000],
    ['maxAttributeBytes', policy.maxAttributeBytes, 1024 * 1024],
  ] as const) if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new FieldsLifecycleError('validation', 'block policy value is out of bounds', `policy.${name}`)
}
function plainRecord(value: unknown, field: string): Record<string, unknown> {
  const serialized = jsonValue(value, field)
  if (typeof serialized !== 'object' || serialized === null || Array.isArray(serialized)) throw new FieldsLifecycleError('validation', 'must be an object', field)
  return serialized as Record<string, unknown>
}
function hasPassword(fields: readonly import('./schema.js').AnyFieldDefinition[]): boolean {
  for (const field of fields) {
    if (field.type === 'password') return true
    if (field.type === 'group' || field.type === 'repeater') { if (hasPassword((field.settings as { fields: readonly import('./schema.js').AnyFieldDefinition[] }).fields)) return true }
    if (field.type === 'flexible') for (const layout of (field.settings as { layouts: readonly { fields: readonly import('./schema.js').AnyFieldDefinition[] }[] }).layouts) if (hasPassword(layout.fields)) return true
  }
  return false
}
async function validateBlockFieldMap(fields: readonly import('./schema.js').AnyFieldDefinition[], input: unknown, context: FieldsContext, field: string, mode: 'block' | 'stored-values' = 'block'): Promise<FieldValueMap> {
  const source = plainRecord(input, field), definitions = new Map(fields.map((definition) => [definition.key, definition])), output: Record<string, unknown> = {}
  for (const name of Object.keys(source)) if (!definitions.has(name)) throw new FieldsLifecycleError('validation', 'block value names an unknown field', `${field}.${name}`)
  const registry = context.fieldTypeRegistry ?? createFieldTypeRegistry()
  const auth = authorizedFieldsContext(context)
  const valueContext = {
    sanitizer: context.sanitizer,
    mediaMetadata: context.mediaMetadata,
    ...(context.cloneResolver ? { cloneResolver: { resolve: (definition: import('./schema.js').AnyFieldDefinition) => context.cloneResolver!.resolve(definition) } } : {}),
    authorization: {
      assertTarget: async (target: { entityType: string; id: string }, action: 'readTarget' | 'writeReverseTarget') => {
        try { await auth.authorization.assert(auth.principal, action, { entityType: target.entityType, entityId: target.id }) }
        catch { throw new FieldsLifecycleError('access-denied', 'block field target is unavailable') }
      },
    },
  }
  for (const definition of fields) {
    if (definition.type === 'message' || definition.type === 'accordion' || definition.type === 'tab') continue
    const present = Object.prototype.hasOwnProperty.call(source, definition.key)
    if (!present) { if (definition.required) throw new FieldsLifecycleError('validation', 'required block field is missing', `${field}.${definition.key}`); continue }
    const value = source[definition.key]
    if (definition.type === 'password') {
      const password = plainRecord(value, `${field}.${definition.key}`)
      if (Object.keys(password).length !== 1 || typeof password.configured !== 'boolean') throw new FieldsLifecycleError('validation', 'block documents may contain only the redacted password configured marker', `${field}.${definition.key}`)
      output[definition.key] = Object.freeze({ configured: password.configured })
      continue
    }
    if (definition.type === 'group') {
      output[definition.key] = await validateBlockFieldMap((definition.settings as { fields: readonly import('./schema.js').AnyFieldDefinition[] }).fields, value, context, `${field}.${definition.key}`, mode)
      continue
    }
    if (definition.type === 'repeater') {
      if (!Array.isArray(value)) throw new FieldsLifecycleError('validation', 'repeater block value must be an array', `${field}.${definition.key}`)
      const settings = definition.settings as { fields: readonly import('./schema.js').AnyFieldDefinition[]; min?: number; max?: number }
      if (settings.min !== undefined && value.length < settings.min || settings.max !== undefined && value.length > settings.max) throw new FieldsLifecycleError('validation', 'repeater row count violates definition', `${field}.${definition.key}`)
      const rowIds = new Set<string>(), rows = []
      for (let index = 0; index < value.length; index++) {
        const row = plainRecord(value[index], `${field}.${definition.key}.${index}`), rowId = string(row.rowId, `${field}.${definition.key}.${index}.rowId`, 256)
        if (rowIds.has(rowId)) throw new FieldsLifecycleError('validation', 'repeater row id is duplicated', `${field}.${definition.key}.${index}.rowId`)
        rowIds.add(rowId)
        rows.push(Object.freeze({ rowId, values: await validateBlockFieldMap(settings.fields, row.values, context, `${field}.${definition.key}.${index}.values`, mode) }))
      }
      output[definition.key] = Object.freeze(rows)
      continue
    }
    if (definition.type === 'flexible') {
      if (!Array.isArray(value)) throw new FieldsLifecycleError('validation', 'flexible block value must be an array', `${field}.${definition.key}`)
      const settings = definition.settings as { layouts: readonly { key: string; fields: readonly import('./schema.js').AnyFieldDefinition[] }[]; min?: number; max?: number }
      if (settings.min !== undefined && value.length < settings.min || settings.max !== undefined && value.length > settings.max) throw new FieldsLifecycleError('validation', 'flexible row count violates definition', `${field}.${definition.key}`)
      const rowIds = new Set<string>(), rows = []
      for (let index = 0; index < value.length; index++) {
        const row = plainRecord(value[index], `${field}.${definition.key}.${index}`), rowId = string(row.rowId, `${field}.${definition.key}.${index}.rowId`, 256), layoutKey = key(row.layoutKey, `${field}.${definition.key}.${index}.layoutKey`)
        if (rowIds.has(rowId)) throw new FieldsLifecycleError('validation', 'flexible row id is duplicated', `${field}.${definition.key}.${index}.rowId`)
        rowIds.add(rowId)
        const layout = settings.layouts.find((candidate) => candidate.key === layoutKey)
        if (!layout) throw new FieldsLifecycleError('validation', 'flexible row references unknown layout', `${field}.${definition.key}.${index}.layoutKey`)
        rows.push(Object.freeze({ rowId, layoutKey, values: await validateBlockFieldMap(layout.fields, row.values, context, `${field}.${definition.key}.${index}.values`, mode) }))
      }
      output[definition.key] = Object.freeze(rows)
      continue
    }
    if (definition.type === 'clone') {
      if (!context.cloneResolver) throw new FieldsLifecycleError('capability-unavailable', 'clone resolver is required for block field validation')
      output[definition.key] = await validateBlockFieldMap(context.cloneResolver.resolve(definition), value, context, `${field}.${definition.key}`, mode)
      continue
    }
    output[definition.key] = mode === 'stored-values' && value === null && !definition.required
      ? null
      : await validateFieldValue(definition, value, registry, valueContext)
  }
  return Object.freeze(output) as FieldValueMap
}
function structureSignature(nodes: readonly BlockNode[] | undefined): readonly FieldStorageValue[] {
  return Object.freeze((nodes ?? []).map((node) => node.kind === 'reusable'
    ? Object.freeze({ kind: 'reusable', reusableId: node.reusableId })
    : Object.freeze({ kind: 'inline', type: node.type, children: structureSignature(node.children) })))
}
function checkTemplateLock(definition: FieldBlockDefinition, children: readonly BlockNode[] | undefined): void {
  if (!definition.template || definition.templateLock === undefined || definition.templateLock === false) return
  const expected = structureSignature(definition.template), actual = structureSignature(children)
  if (definition.templateLock === 'insert') {
    if (actual.length < expected.length || JSON.stringify(actual.slice(0, expected.length)) !== JSON.stringify(expected)) throw new FieldsLifecycleError('validation', 'children violate insert template lock', definition.key)
    return
  }
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new FieldsLifecycleError('validation', `children violate ${definition.templateLock} template lock`, definition.key)
}
function allowedAttributeKeys(definition: FieldBlockDefinition): ReadonlySet<string> {
  const allowed = new Set<string>()
  if (definition.supports?.anchor) allowed.add('anchor')
  if (definition.supports?.className) allowed.add('className')
  if ((definition.align?.length ?? 0) > 0) allowed.add('align')
  return allowed
}

export async function validateBlockDocument(document: BlockDocument, registry: ResolvedFieldBlockRegistry, resolver: ReusableBlockResolver, context: FieldsContext, policy: BlockPolicy): Promise<ValidatedBlockDocument> {
  validatePolicy(policy)
  const normalized = normalizeDocument(document, policy)
  const byteCount = new TextEncoder().encode(JSON.stringify(normalized)).byteLength
  if (byteCount > policy.maxBytes) throw new FieldsLifecycleError('validation', 'block document exceeds byte limit')
  authorizedFieldsContext(context)
  const expanded = { nodes: 0 }
  const typeCounts = new Map<string, number>()
  const reusableStack = new Set<string>()

  const validateDocument = async (input: BlockDocument, ancestors: readonly string[], localIds: Set<string>, depth: number): Promise<readonly ValidatedBlockNode[]> => {
    const result: ValidatedBlockNode[] = []
    for (let index = 0; index < input.roots.length; index++) result.push(await validateNode(input.roots[index]!, ancestors, localIds, depth, `roots.${index}`))
    return Object.freeze(result)
  }
  const validateNode = async (node: BlockNode, ancestors: readonly string[], localIds: Set<string>, depth: number, field: string): Promise<ValidatedBlockNode> => {
    if (depth > policy.maxDepth) throw new FieldsLifecycleError('validation', 'expanded block document exceeds maximum depth', field)
    if (++expanded.nodes > policy.maxNodes) throw new FieldsLifecycleError('validation', 'expanded block document exceeds maximum node count', field)
    if (localIds.has(node.id)) throw new FieldsLifecycleError('validation', 'block node id is duplicated', `${field}.id`)
    localIds.add(node.id)
    if (node.kind === 'reusable') {
      await assertFieldsAuthorized(context, 'read', { entityType: 'reusableBlock', entityId: node.reusableId })
      let resolved: { document: BlockDocument; version: number } | null
      try { resolved = await resolver.resolve(node.reusableId, context) } catch { throw new FieldsLifecycleError('access-denied', 'reusable block is unavailable') }
      if (!resolved) throw new FieldsLifecycleError('access-denied', 'reusable block is unavailable')
      const cycleKey = `${node.reusableId}@${resolved.version}`
      if (reusableStack.has(cycleKey)) throw new FieldsLifecycleError('validation', 'reusable block cycle detected', field)
      reusableStack.add(cycleKey)
      const nested = normalizeDocument(resolved.document, policy)
      await validateDocument(nested, ancestors, new Set<string>(), depth + 1)
      reusableStack.delete(cycleKey)
      return Object.freeze({ ...node, [validatedBlockNodeBrand]: true }) as ValidatedReusableBlockNode
    }

    const version = await registry.definitions.resolve(node.type, node.blockDefinitionRevision)
    if (!version) throw new FieldsLifecycleError('integrity', 'pinned block definition is unavailable', node.type)
    if (version.blockKey !== node.type || version.definition.key !== node.type) throw new FieldsLifecycleError('integrity', 'pinned block definition identity mismatch', node.type)
    const current = registry.blocks.get(node.type)
    if ((!current || !current.active) && policy.allowUnknownPreserved !== true) throw new FieldsLifecycleError('validation', 'block type is not active in the current registry', node.type)
    const parentType = ancestors.at(-1)
    if ((version.definition.parent?.length ?? 0) > 0 && (!parentType || !version.definition.parent!.includes(parentType))) throw new FieldsLifecycleError('validation', 'block violates parent restriction', node.type)
    if ((version.definition.ancestor?.length ?? 0) > 0 && !ancestors.some((ancestor) => version.definition.ancestor!.includes(ancestor))) throw new FieldsLifecycleError('validation', 'block violates ancestor restriction', node.type)
    const count = (typeCounts.get(node.type) ?? 0) + 1
    typeCounts.set(node.type, count)
    if (version.definition.supports?.multiple === false && count > 1) throw new FieldsLifecycleError('validation', 'block definition does not allow multiple instances', node.type)
    if ((node.children?.length ?? 0) > 0 && version.definition.supports?.innerBlocks !== true) throw new FieldsLifecycleError('validation', 'block definition does not allow children', node.type)
    checkTemplateLock(version.definition, node.children)

    const expectedGroups = [...version.definition.fieldGroupKeys].sort()
    const actualGroups = node.fieldGroups.map((group) => group.groupKey).sort()
    if (JSON.stringify(expectedGroups) !== JSON.stringify(actualGroups)) throw new FieldsLifecycleError('validation', 'block must contain exactly one value namespace per configured field group', node.type)
    const fieldGroups: BlockFieldGroupValue[] = []
    for (const groupValue of node.fieldGroups) {
      const groupVersion = await registryFieldResolver(registry)(groupValue.groupKey, groupValue.definitionRevision)
      if (hasPassword(groupVersion.definition.fields)) {
        // Passwords are accepted only as redacted read markers by validateBlockFieldMap; raw writes are impossible here.
      }
      const values = await validateBlockFieldMap(groupVersion.definition.fields, groupValue.values, context, `${field}.fieldGroups.${groupValue.groupKey}`)
      fieldGroups.push(Object.freeze({ groupKey: groupValue.groupKey, definitionRevision: groupValue.definitionRevision, values }))
    }
    const allowedAttributes = allowedAttributeKeys(version.definition)
    for (const name of Object.keys(node.attributes ?? {})) {
      if (!allowedAttributes.has(name)) throw new FieldsLifecycleError('validation', 'block attribute is not registered by the definition', `${field}.attributes.${name}`)
      if (name === 'align' && typeof node.attributes?.align === 'string' && !(version.definition.align ?? []).includes(node.attributes.align as never)) throw new FieldsLifecycleError('validation', 'block alignment is not allowed', `${field}.attributes.align`)
    }
    const children: ValidatedBlockNode[] = []
    for (let index = 0; index < (node.children?.length ?? 0); index++) children.push(await validateNode(node.children![index]!, [...ancestors, node.type], localIds, depth + 1, `${field}.children.${index}`))
    return Object.freeze({ ...node, fieldGroups: Object.freeze(fieldGroups), ...(children.length ? { children: Object.freeze(children) } : node.children ? { children: Object.freeze([]) } : {}), [validatedBlockNodeBrand]: true }) as ValidatedInlineBlockNode
  }

  // Exact immutable group versions use the reader captured by resolveFieldBlocks.
  const roots = await validateDocument(normalized, Object.freeze([]), new Set<string>(), 1)
  return Object.freeze({ version: 1, roots, [validatedBlockDocumentBrand]: true, [validatedRegistryVersion]: registry.version }) as ValidatedBlockDocument
}

type BlockRegistryFieldResolver = (groupKey: string, revision: number) => Promise<FieldDefinitionVersion>
const registryFieldResolvers = new WeakMap<ResolvedFieldBlockRegistry, BlockRegistryFieldResolver>()
function registryFieldResolver(registry: ResolvedFieldBlockRegistry): BlockRegistryFieldResolver {
  const resolve = registryFieldResolvers.get(registry)
  if (!resolve) throw new FieldsLifecycleError('capability-unavailable', 'block registry has no immutable field-definition reader')
  return resolve
}
function attachRegistryReader(registry: ResolvedFieldBlockRegistry, reader: FieldsReader): ResolvedFieldBlockRegistry {
  registryFieldResolvers.set(registry, (groupKey, revision) => resolveFieldDefinitionVersion(reader, groupKey, revision, { publishedOnly: true }))
  return registry
}

export function parseBlockDocument(input: string, policy: BlockPolicy): BlockDocument {
  validatePolicy(policy)
  const bytes = new TextEncoder().encode(input).byteLength
  if (bytes > policy.maxBytes) throw new FieldsLifecycleError('validation', 'block document exceeds byte limit')
  let parsed: unknown
  try { parsed = JSON.parse(input) as unknown } catch { throw new FieldsLifecycleError('validation', 'block document is not valid JSON') }
  return normalizeDocument(parsed, policy)
}
function isValidatedDocument(document: ValidatedBlockDocument): boolean { return (document as unknown as Record<PropertyKey, unknown>)[validatedBlockDocumentBrand] === true }
export function serializeBlockDocument(document: ValidatedBlockDocument): string {
  if (!isValidatedDocument(document)) throw new FieldsLifecycleError('validation', 'block document has not passed validation')
  return JSON.stringify({ version: 1, roots: document.roots })
}
export async function validateBlockPublication(document: ValidatedBlockDocument, registry: ResolvedFieldBlockRegistry, resolver: ReusableBlockResolver, context: FieldsContext, policy: BlockPolicy): Promise<void> {
  if (!isValidatedDocument(document)) throw new FieldsLifecycleError('validation', 'block document has not passed validation')
  await validateBlockDocument(parseBlockDocument(serializeBlockDocument(document), policy), registry, resolver, context, { ...policy, allowUnknownPreserved: false })
}
export async function renderBlockDocument<R>(document: ValidatedBlockDocument, registry: ResolvedFieldBlockRegistry, resolver: ReusableBlockResolver, renderer: BlockRenderer<R>, context: FieldsContext): Promise<R[]> {
  if (!isValidatedDocument(document)) throw new FieldsLifecycleError('validation', 'block document has not passed validation')
  const output: R[] = []
  const walk = async (nodes: readonly ValidatedBlockNode[]): Promise<void> => {
    for (const node of nodes) {
      if (node.kind === 'reusable') {
        await assertFieldsAuthorized(context, 'read', { entityType: 'reusableBlock', entityId: node.reusableId })
        const resolved = await resolver.resolve(node.reusableId, context)
        if (!resolved) throw new FieldsLifecycleError('access-denied', 'reusable block is unavailable')
        const validated = await validateBlockDocument(resolved.document, registry, resolver, context, DEFAULT_BLOCK_POLICY)
        await walk(validated.roots)
        continue
      }
      const definition = await registry.definitions.resolve(node.type, node.blockDefinitionRevision)
      if (!definition) throw new FieldsLifecycleError('integrity', 'pinned block definition is unavailable', node.type)
      output.push(await renderer.render(node, definition, context))
      if (node.children) await walk(node.children)
    }
  }
  await walk(document.roots)
  return output
}

function parseDefinitionVersions(value: unknown): Readonly<Record<string, number>> {
  const source = parseJson(value, 'definitionVersions')
  if (typeof source !== 'object' || source === null || Array.isArray(source)) throw new FieldsLifecycleError('integrity', 'definition version map is malformed')
  const output: Record<string, number> = {}
  for (const [name, raw] of Object.entries(source as Record<string, unknown>)) output[name] = positiveInt(raw, `definitionVersions.${name}`)
  return Object.freeze(output)
}
export function collectDefinitionVersions(document: BlockDocument): Readonly<Record<string, number>> {
  const output: Record<string, number> = {}
  const set = (name: string, revision: number) => {
    const previous = output[name]
    if (previous !== undefined && previous !== revision) throw new FieldsLifecycleError('integrity', 'one current document cannot mix revisions for the same definition identity', name)
    output[name] = revision
  }
  const walk = (nodes: readonly BlockNode[]) => {
    for (const node of nodes) {
      if (node.kind === 'reusable') continue
      set(`block:${node.type}`, node.blockDefinitionRevision)
      for (const group of node.fieldGroups) set(`group:${group.groupKey}`, group.definitionRevision)
      if (node.children) walk(node.children)
    }
  }
  walk(document.roots)
  return Object.freeze(output)
}
async function readDocumentRow(db: FieldsReader, ref: EntityRef): Promise<DocumentRow | null> {
  const rows = await executeRows<DocumentRow>(db, sql`SELECT entity_type AS "entityType", entity_id AS "entityId", version, document, definition_versions AS "definitionVersions", parent_revision_id AS "parentRevisionId", updated_by AS "updatedBy", updated_at AS "updatedAt" FROM field_block_documents WHERE entity_type = ${ref.entityType} AND entity_id = ${ref.entityId} LIMIT 1`)
  return rows[0] ?? null
}
export async function currentDocumentFromRow(
  row: Pick<DocumentRow, 'entityType' | 'entityId' | 'version' | 'document' | 'definitionVersions'>,
): Promise<CurrentBlockDocument> {
  const document = normalizeDocument(parseJson(row.document, 'block document'), DEFAULT_BLOCK_POLICY)
  const definitionVersions = parseDefinitionVersions(row.definitionVersions)
  const version = await fieldsRequestHash({ rowVersion: Number(row.version), document, definitionVersions })
  return Object.freeze({ ref: Object.freeze({ entityType: row.entityType, entityId: row.entityId }), document, version, definitionVersions })
}
export async function getBlockDocument(db: FieldsReader, ref: EntityRef, context: FieldsContext): Promise<CurrentBlockDocument | null> {
  await assertFieldsAuthorized(context, 'read', ref)
  const row = await readDocumentRow(db, ref)
  return row ? currentDocumentFromRow(row) : null
}
async function blockDocumentRequest(ref: EntityRef, document: ValidatedBlockDocument,
  mutation: Omit<BlockDocumentMutationOptions, 'expectedTransactionIdentity'>, registry: ResolvedFieldBlockRegistry,
) {
  if (!isValidatedDocument(document)) throw new FieldsLifecycleError('validation', 'block document has not passed validation')
  if (document[validatedRegistryVersion] !== registry.version) throw new FieldsLifecycleError('stale-version', 'block registry changed after document validation')
  if (!mutation.parentRevisionId || mutation.parentRevisionId.length > 256) throw new FieldsLifecycleError('validation', 'parentRevisionId is required', 'parentRevisionId')
  const definitionVersions = collectDefinitionVersions(document)
  const serialized = serializeBlockDocument(document)
  const requestHash = await fieldsRequestHash({ ref, expectedVersion: mutation.expectedVersion, document: JSON.parse(serialized), definitionVersions, parentRevisionId: mutation.parentRevisionId, registryVersion: registry.version })
  return { definitionVersions, serialized, requestHash }
}

function writeBlockDocument(row: DocumentRow) {
  return sql`INSERT INTO field_block_documents (entity_type, entity_id, version, document, definition_versions, parent_revision_id, updated_by, updated_at)
    VALUES (${row.entityType}, ${row.entityId}, ${row.version}, ${row.document}, ${JSON.stringify(row.definitionVersions)}, ${row.parentRevisionId}, ${row.updatedBy}, ${row.updatedAt})
    ON CONFLICT (entity_type, entity_id) DO UPDATE SET version = EXCLUDED.version, document = EXCLUDED.document,
      definition_versions = EXCLUDED.definition_versions, parent_revision_id = EXCLUDED.parent_revision_id,
      updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`
}

/**
 * Saves the blocks of a record. A read-only field changes only when the principal has the capability `fields.editReadOnly`, or is `system`.
 * Otherwise this throws `FieldValidationError` with the place in `field`.
 */
export async function setBlockDocument(tx: FieldsTransaction, ref: EntityRef, document: ValidatedBlockDocument, mutation: BlockDocumentMutationOptions, registry: ResolvedFieldBlockRegistry, context: FieldsContext): Promise<CurrentBlockDocument> {
  assertActiveFieldsTransaction(tx, mutation.expectedTransactionIdentity)
  const authorized = await assertFieldsAuthorized(context, 'write', ref)
  const { definitionVersions, serialized, requestHash } = await blockDocumentRequest(ref, document, mutation, registry)
  const receipt = await readFieldsReceipt(tx, mutation.operationId)
  if (receipt) {
    assertReceiptReplay(receipt, { kind: 'fields:set-block-document', context: authorized, requestHash })
    const replayRow = await readDocumentRow(tx, ref)
    if (!replayRow) throw new FieldsLifecycleError('integrity', 'committed block document receipt has no document')
    return currentDocumentFromRow(replayRow)
  }
  const existingRow = await readDocumentRow(tx, ref)
  const existing = existingRow ? await currentDocumentFromRow(existingRow) : null
  const currentVersion = existing?.version ?? EMPTY_BLOCK_DOCUMENT_VERSION
  if (currentVersion !== mutation.expectedVersion) throw new FieldsLifecycleError('stale-version', 'block document changed')
  await assertReadOnlyBlocks(tx, tx, authorized, existing?.document, JSON.parse(serialized) as BlockDocument)
  const numericVersion = Number(existingRow?.version ?? 0) + 1
  const now = new Date().toISOString()
  const row: DocumentRow = { entityType: ref.entityType, entityId: ref.entityId, version: numericVersion, document: serialized, definitionVersions, parentRevisionId: mutation.parentRevisionId, updatedBy: authorized.principal.id, updatedAt: now }
  await tx.execute(writeBlockDocument(row))
  const result = await currentDocumentFromRow(row)
  await writeFieldsReceipt(tx, { operationId: mutation.operationId, kind: 'fields:set-block-document', context: authorized, requestHash, result: Object.freeze({ version: result.version }) })
  return result
}

/** Prepare the canonical document and receipt for one host-owned native D1 batch. */
export async function prepareSetBlockDocumentD1(
  db: Pick<D1Client, 'execute' | 'prepare'>, ref: EntityRef, document: ValidatedBlockDocument,
  mutation: D1BlockDocumentMutationOptions, registry: ResolvedFieldBlockRegistry, context: FieldsContext,
): Promise<D1PreparedContribution<CurrentBlockDocument>> {
  const authorized = await assertFieldsAuthorized(context, 'write', ref)
  if (typeof mutation.prepareEvidence !== 'function') {
    throw new FieldsLifecycleError('capability-unavailable', 'D1 block writes require prepared host evidence')
  }
  if (typeof mutation.operationId !== 'string' || !mutation.operationId || mutation.operationId.length > 256) {
    throw new FieldsLifecycleError('validation', 'operationId is required', 'operationId')
  }
  const { definitionVersions, serialized, requestHash } = await blockDocumentRequest(ref, document, mutation, registry)
  const encoder = new TextEncoder()
  const bounded = (value: string) => {
    if (encoder.encode(value).byteLength > 1_000_000) {
      throw new FieldsLifecycleError('validation', 'block document exceeds the D1 bound-value limit', 'd1BoundValueBytes')
    }
    return value
  }
  bounded(serialized)
  bounded(JSON.stringify(definitionVersions))

  const kind = 'fields:set-block-document:d1'
  const scope = principalScope(authorized)
  const receipt = await readFieldsReceipt(db, mutation.operationId)
  const evidence = mutation.prepareEvidence(Object.freeze({ prepare: db.prepare.bind(db) }))
  if (!Array.isArray(evidence) || evidence.length === 0 || evidence.length > 47) {
    throw new FieldsLifecycleError('capability-unavailable', 'D1 block writes require bounded host evidence')
  }
  if (receipt) {
    assertReceiptReplay(receipt, { kind, context: authorized, requestHash })
    const result = receipt.result
    if (typeof result !== 'object' || result === null || !('version' in result) || typeof result.version !== 'string') {
      throw new FieldsLifecycleError('integrity', 'block document receipt is malformed')
    }
    const guard = db.prepare(sql`SELECT CASE WHEN EXISTS (SELECT 1 FROM fields_operation_receipts
      WHERE operation_id = ${mutation.operationId} AND kind = ${kind} AND principal_scope = ${scope}
        AND request_hash = ${requestHash} AND result = ${JSON.stringify(result)})
      THEN 1 ELSE json_extract('block-receipt-changed', '$') END AS ok`)
    return Object.freeze({ items: Object.freeze([guard, ...evidence] as const), result: Object.freeze({
      ref: Object.freeze({ ...ref }), document: normalizeDocument(JSON.parse(serialized), DEFAULT_BLOCK_POLICY),
      version: result.version, definitionVersions,
    }) })
  }

  const current = await readDocumentRow(db, ref)
  const before = current ? await currentDocumentFromRow(current) : undefined
  if ((before?.version ?? EMPTY_BLOCK_DOCUMENT_VERSION) !== mutation.expectedVersion) throw new FieldsLifecycleError('stale-version', 'block document changed')
  await assertReadOnlyBlocks(db, db, authorized, before?.document, JSON.parse(serialized) as BlockDocument)
  const identity = sql`entity_type = ${ref.entityType} AND entity_id = ${ref.entityId}`
  const currentGuard = current
    ? sql`EXISTS (SELECT 1 FROM field_block_documents WHERE ${identity} AND version = ${Number(current.version)}
        AND document = ${bounded(String(current.document))} AND definition_versions = ${bounded(String(current.definitionVersions))}
        AND parent_revision_id = ${current.parentRevisionId} AND updated_by = ${current.updatedBy} AND updated_at = ${current.updatedAt})`
    : sql`NOT EXISTS (SELECT 1 FROM field_block_documents WHERE ${identity})`
  const guard = db.prepare(sql`SELECT CASE WHEN ${currentGuard}
    AND NOT EXISTS (SELECT 1 FROM fields_operation_receipts WHERE operation_id = ${mutation.operationId})
    THEN 1 ELSE json_extract('block-document-changed', '$') END AS ok`)
  const now = new Date().toISOString()
  const row: DocumentRow = { entityType: ref.entityType, entityId: ref.entityId, version: Number(current?.version ?? 0) + 1,
    document: serialized, definitionVersions, parentRevisionId: mutation.parentRevisionId, updatedBy: authorized.principal.id, updatedAt: now }
  const result = await currentDocumentFromRow(row)
  const write = db.prepare(writeBlockDocument(row))
  const commitReceipt = db.prepare(sql`INSERT INTO fields_operation_receipts
    (operation_id, kind, principal_scope, request_hash, result, created_at)
    VALUES (${mutation.operationId}, ${kind}, ${scope}, ${requestHash}, ${JSON.stringify({ version: result.version })}, ${now})`)
  return Object.freeze({ items: Object.freeze([guard, ...evidence, write, commitReceipt] as const), result })
}

export async function deleteBlockDocument(tx: FieldsTransaction, ref: EntityRef, mutation: BlockDocumentMutationOptions, context: FieldsContext): Promise<void> {
  assertActiveFieldsTransaction(tx, mutation.expectedTransactionIdentity)
  const authorized = await assertFieldsAuthorized(context, 'write', ref)
  if (!mutation.parentRevisionId || mutation.parentRevisionId.length > 256) throw new FieldsLifecycleError('validation', 'parentRevisionId is required', 'parentRevisionId')
  const requestHash = await fieldsRequestHash({ ref, expectedVersion: mutation.expectedVersion, parentRevisionId: mutation.parentRevisionId })
  const receipt = await readFieldsReceipt(tx, mutation.operationId)
  if (receipt) { assertReceiptReplay(receipt, { kind: 'fields:delete-block-document', context: authorized, requestHash }); return }
  const existingRow = await readDocumentRow(tx, ref)
  const existing = existingRow ? await currentDocumentFromRow(existingRow) : null
  const currentVersion = existing?.version ?? EMPTY_BLOCK_DOCUMENT_VERSION
  if (currentVersion !== mutation.expectedVersion) throw new FieldsLifecycleError('stale-version', 'block document changed')
  await tx.execute(sql`DELETE FROM field_block_documents WHERE entity_type = ${ref.entityType} AND entity_id = ${ref.entityId}`)
  await writeFieldsReceipt(tx, { operationId: mutation.operationId, kind: 'fields:delete-block-document', context: authorized, requestHash, result: Object.freeze({ deleted: existing !== null }) })
}

export function createReusableBlockResolver(db: FieldsReader): ReusableBlockResolver {
  return Object.freeze({
    resolve: async (id: string) => {
      const rows = await executeRows<Record<string, unknown>>(db, sql`SELECT version, document FROM field_reusable_blocks WHERE id = ${id} AND deleted_at IS NULL LIMIT 1`)
      const row = rows[0]
      if (!row) return null
      return Object.freeze({ document: normalizeDocument(parseJson(row.document, 'reusable block document'), DEFAULT_BLOCK_POLICY), version: positiveInt(row.version, 'reusableBlock.version') })
    },
  })
}

interface BlockCorpusEntry extends Record<string, unknown> { section: 'current' | 'reusable' | 'revision'; identity: string; entityType: string; payload: unknown }
interface BlockCorpus {
  readonly version: string
  readonly hash: string
  readonly entries: readonly BlockCorpusEntry[]
  readonly templateOwners: readonly string[]
  readonly affectedDefinitionVersions: number
  readonly entityTypes: readonly string[]
}
function documentReferencesType(document: BlockDocument, blockKey: string): boolean {
  const walk = (nodes: readonly BlockNode[]): boolean => nodes.some((node) => node.kind === 'inline' && (node.type === blockKey || walk(node.children ?? [])))
  return walk(document.roots)
}
function transformDocumentType(document: BlockDocument, from: string, to: string, revision: number): BlockDocument {
  const walk = (nodes: readonly BlockNode[]): readonly BlockNode[] => Object.freeze(nodes.map((node) => {
    if (node.kind === 'reusable') return node
    const children = node.children ? walk(node.children) : undefined
    return Object.freeze({ ...node, ...(node.type === from ? { type: to, blockDefinitionRevision: revision } : {}), ...(children ? { children } : {}) })
  }))
  return Object.freeze({ version: 1, roots: walk(document.roots) })
}
async function blockCorpus(db: FieldsReader, blockKey: string, complete = false): Promise<BlockCorpus> {
  const metadata = complete ? sql`, updated_by AS "updatedBy", updated_at AS "updatedAt"` : sql.empty()
  const historyMetadata = complete ? sql`, parent_revision_id AS "parentRevisionId", parent_autosave_id AS "parentAutosaveId",
    retention_class AS "retentionClass", "values", created_at AS "createdAt", created_by AS "createdBy"` : sql.empty()
  const currentRows = await executeRows<Record<string, unknown>>(db, sql`SELECT entity_type AS "entityType", entity_id AS "entityId", version, document, definition_versions AS "definitionVersions", parent_revision_id AS "parentRevisionId" ${metadata} FROM field_block_documents ORDER BY entity_type, entity_id`)
  const reusableRows = await executeRows<Record<string, unknown>>(db, sql`SELECT id, version, document, definition_versions AS "definitionVersions", deleted_at AS "deletedAt" ${metadata} FROM field_reusable_blocks ORDER BY id`)
  const revisionRows = await executeRows<Record<string, unknown>>(db, sql`SELECT id, entity_type AS "entityType", entity_id AS "entityId", kind, block_document AS "blockDocument", definition_versions AS "definitionVersions", source_version AS "sourceVersion" ${historyMetadata} FROM field_revisions WHERE block_document IS NOT NULL ORDER BY entity_type, entity_id, id`)
  const definitionRows = await readCurrentRows(db)
  const versionRows = await executeRows<Record<string, unknown>>(db, sql`SELECT revision, canonical_hash AS "canonicalHash" FROM field_block_definition_versions WHERE block_key = ${blockKey} ORDER BY revision`)
  const entries: BlockCorpusEntry[] = [], entityTypes = new Set<string>(), templateOwners: string[] = []
  for (const row of currentRows) {
    const document = normalizeDocument(parseJson(row.document, 'block document'), DEFAULT_BLOCK_POLICY)
    if (!documentReferencesType(document, blockKey)) continue
    const entityType = String(row.entityType)
    entityTypes.add(entityType)
    entries.push({ section: 'current', identity: `${entityType}:${String(row.entityId)}`, entityType, payload: complete ? row : { entityId: row.entityId, version: row.version, document, definitionVersions: parseJson(row.definitionVersions, 'definitionVersions'), parentRevisionId: row.parentRevisionId } })
  }
  for (const row of reusableRows) {
    const document = normalizeDocument(parseJson(row.document, 'reusable block document'), DEFAULT_BLOCK_POLICY)
    if (!documentReferencesType(document, blockKey)) continue
    entityTypes.add('reusableBlock')
    entries.push({ section: 'reusable', identity: String(row.id), entityType: 'reusableBlock', payload: complete ? row : { version: row.version, document, definitionVersions: parseJson(row.definitionVersions, 'definitionVersions'), deletedAt: row.deletedAt ?? null } })
  }
  for (const row of revisionRows) {
    const document = normalizeDocument(parseJson(row.blockDocument, 'revision block document'), DEFAULT_BLOCK_POLICY)
    if (!documentReferencesType(document, blockKey)) continue
    const entityType = String(row.entityType)
    entityTypes.add(entityType)
    entries.push({ section: 'revision', identity: String(row.id), entityType, payload: complete ? row : { entityId: row.entityId, kind: row.kind, document, definitionVersions: parseJson(row.definitionVersions, 'definitionVersions'), sourceVersion: row.sourceVersion } })
  }
  for (const row of definitionRows) if (row.key !== blockKey && templateTypes(resolvedCurrent(row).template).has(blockKey)) templateOwners.push(row.key)
  entries.sort((left, right) => left.section.localeCompare(right.section) || left.identity.localeCompare(right.identity))
  templateOwners.sort()
  const identity = entries.map((entry) => ({ section: entry.section, identity: entry.identity, entityType: entry.entityType }))
  const version = await fieldsRequestHash({ identity, templateOwners, definitionVersions: versionRows.map((row) => row.revision) })
  const hash = await fieldsRequestHash({ entries, templateOwners, definitionVersions: versionRows })
  return Object.freeze({ version, hash, entries: Object.freeze(entries), templateOwners: Object.freeze(templateOwners), affectedDefinitionVersions: versionRows.length, entityTypes: Object.freeze([...entityTypes].sort()) })
}
function containsBlockTypeD1(document: SQLWrapper, blockKey: string) {
  return sql`EXISTS (WITH RECURSIVE block_nodes(node) AS (
    SELECT value FROM json_each(${document}, '$.roots') WHERE type = 'object'
    UNION ALL
    SELECT child.value FROM block_nodes parent CROSS JOIN json_each(parent.node, '$.children') child
      WHERE child.type = 'object' AND json_extract(parent.node, '$.kind') = 'inline'
  ) SELECT 1 FROM block_nodes WHERE json_extract(node, '$.kind') = 'inline' AND json_extract(node, '$.type') = ${blockKey})`
}

function blockCorpusQueriesD1(blockKey: string) {
  return {
    current: sql`(SELECT json_group_array(json_object('entityType', d.entity_type, 'entityId', d.entity_id, 'document', d.document,
      'version', d.version, 'definitionVersions', d.definition_versions, 'parentRevisionId', d.parent_revision_id,
      'updatedBy', d.updated_by, 'updatedAt', d.updated_at, 'hostSessionId', d.host_session_id)) FROM
      (SELECT * FROM field_block_documents d WHERE ${blockSessionIsVisible(sql`d.host_session_id`)}
        AND ${containsBlockTypeD1(sql`d.document`, blockKey)} ORDER BY d.entity_type, d.entity_id) d)`,
    reusable: sql`(SELECT json_group_array(json_object('id', d.id, 'document', d.document, 'version', d.version,
      'definitionVersions', d.definition_versions, 'deletedAt', d.deleted_at, 'updatedBy', d.updated_by,
      'updatedAt', d.updated_at, 'hostSessionId', d.host_session_id)) FROM
      (SELECT * FROM field_reusable_blocks d WHERE ${blockSessionIsVisible(sql`d.host_session_id`)}
        AND ${containsBlockTypeD1(sql`d.document`, blockKey)} ORDER BY d.id) d)`,
    revision: sql`(SELECT json_group_array(json_object('id', d.id, 'entityType', d.entity_type, 'entityId', d.entity_id,
      'document', d.block_document, 'kind', d.kind, 'definitionVersions', d.definition_versions, 'values', d."values",
      'parentRevisionId', d.parent_revision_id, 'parentAutosaveId', d.parent_autosave_id, 'retentionClass', d.retention_class,
      'sourceVersion', d.source_version, 'createdAt', d.created_at, 'createdBy', d.created_by, 'hostSessionId', d.host_session_id)) FROM
      (SELECT * FROM field_revisions d WHERE d.block_document IS NOT NULL AND ${blockSessionIsVisible(sql`d.host_session_id`)}
        AND ${containsBlockTypeD1(sql`d.block_document`, blockKey)} ORDER BY d.entity_type, d.entity_id, d.id) d)`,
    versions: sql`(SELECT json_group_array(json_object('revision', d.revision, 'canonicalHash', d.canonical_hash,
      'definition', d.definition, 'origin', d.origin, 'createdAt', d.created_at, 'hostSessionId', d.host_session_id)) FROM
      (SELECT * FROM field_block_definition_versions d WHERE d.block_key = ${blockKey}
        AND ${blockSessionIsVisible(sql`d.host_session_id`)} ORDER BY d.revision) d)`,
  }
}

async function blockCorpusD1(db: D1BlockReader, blockKey: string, definitions: readonly CurrentBlockRow[]):
  Promise<BlockCorpus & { readonly evidence: readonly BlockD1Evidence[]; readonly versions: readonly Record<string, unknown>[] }> {
  const queries = blockCorpusQueriesD1(blockKey)
  const sections = ['current', 'reusable', 'revision'] as const
  const readSection = async (section: (typeof sections)[number] | 'versions') => {
    const query = queries[section]
    const snapshot = await readBlockEvidenceD1(db, query, `corpus.${section}`)
    if (!snapshot) throw new FieldsLifecycleError('integrity', 'block corpus evidence is unavailable', section)
    return { ...blockD1Evidence(query, snapshot), rows: parseJson(snapshot, 'block corpus evidence') as Record<string, unknown>[] }
  }
  const [documents, versions] = await Promise.all([Promise.all(sections.map(readSection)), readSection('versions')])
  const entries: BlockCorpusEntry[] = []
  const entityTypes = new Set<string>()
  for (const [index, { rows }] of documents.entries()) {
    const section = sections[index]!
    for (const row of rows) {
      const document = normalizeDocument(parseJson(row.document, 'block corpus document'), DEFAULT_BLOCK_POLICY)
      if (!documentReferencesType(document, blockKey)) throw new FieldsLifecycleError('integrity', 'block corpus membership is inconsistent', section)
      const entityType = section === 'reusable' ? 'reusableBlock' : String(row.entityType)
      entityTypes.add(entityType)
      const identity = section === 'current' ? `${entityType}:${String(row.entityId)}` : String(row.id)
      entries.push({ section, entityType, identity, payload: row })
    }
  }
  const templateOwners = definitions.filter(row => row.key !== blockKey && templateTypes(resolvedCurrent(row).template).has(blockKey))
    .map(row => row.key).sort()
  const evidence = [...documents, versions]
  const [version, hash] = await Promise.all([
    fieldsRequestHash({ coordinates: entries.map(({ section, identity, entityType }) => ({ section, identity, entityType })),
      templateOwners, definitionVersions: versions.rows.map(row => row.revision) }),
    fieldsRequestHash({ snapshots: evidence.map(item => item.snapshot), templateOwners }),
  ])
  return { version, hash, entries, templateOwners, affectedDefinitionVersions: versions.rows.length,
    entityTypes: [...entityTypes].sort(), evidence, versions: versions.rows }
}

function blockBackupTargets(corpus: BlockCorpus) {
  const current: [string, string][] = [], reusable: string[] = [], revisions: string[] = []
  for (const entry of corpus.entries) {
    if (entry.section === 'current') current.push([entry.entityType, String((entry.payload as Record<string, unknown>).entityId)])
    else if (entry.section === 'reusable') reusable.push(entry.identity)
    else revisions.push(entry.identity)
  }
  return { current, reusable, revisions }
}

function blockIds(ids: readonly string[]) { return sql`(SELECT value FROM json_each(${JSON.stringify(ids)}))` }
function blockRefs(refs: readonly (readonly [string, string])[]) {
  return sql`(SELECT json_extract(value,'$[0]'), json_extract(value,'$[1]') FROM json_each(${JSON.stringify(refs)}))`
}

async function blockPurgeSafetyD1(db: D1BlockReader, blockKey: string, corpus: BlockCorpus, deleting: boolean) {
  const { current, reusable, revisions } = blockBackupTargets(corpus)
  const pin = `block:${blockKey}`
  const references = (document: SQLWrapper) => sql`EXISTS (SELECT 1 FROM json_tree(${document}) j
    WHERE j.key = 'reusableId' AND j.atom IN ${blockIds(reusable)})`
  const pinOnly = (pins: SQLWrapper) => deleting ? sql` OR EXISTS (SELECT 1 FROM json_each(${pins}) p WHERE p.key = ${pin})` : sql.empty()
  const hidden = (table: string, document: SQLWrapper) => sql`NOT EXISTS (SELECT 1 FROM ${sql.identifier(table)} d
    WHERE NOT ${blockSessionIsVisible(sql`d.host_session_id`)} AND ${containsBlockTypeD1(document, blockKey)})`
  const templateDeps = deleting ? sql` AND NOT EXISTS (SELECT 1 FROM field_block_definition_versions v WHERE v.block_key <> ${blockKey}
    AND ${containsBlockTypeD1(sql`json_object('roots',json_extract(v.definition,'$.template'))`, blockKey)})` : sql.empty()
  const query = sql`(
    ${hidden('field_block_documents', sql`d.document`)} AND ${hidden('field_reusable_blocks', sql`d.document`)} AND
    ${hidden('field_revisions', sql`d.block_document`)} AND
    NOT EXISTS (SELECT 1 FROM field_block_definition_versions d WHERE d.block_key = ${blockKey} AND NOT ${blockSessionIsVisible(sql`d.host_session_id`)}) AND
    NOT EXISTS (SELECT 1 FROM field_block_documents d WHERE (d.entity_type,d.entity_id) NOT IN ${blockRefs(current)}
      AND (${references(sql`d.document`)} ${pinOnly(sql`d.definition_versions`)})) AND
    NOT EXISTS (SELECT 1 FROM field_reusable_blocks d WHERE d.id NOT IN ${blockIds(reusable)}
      AND (${references(sql`d.document`)} ${pinOnly(sql`d.definition_versions`)})) AND
    NOT EXISTS (SELECT 1 FROM field_revisions d WHERE d.id NOT IN ${blockIds(revisions)}
      AND (${references(sql`d.block_document`)} ${pinOnly(sql`d.definition_versions`)})) AND
    NOT EXISTS (SELECT 1 FROM fields_import_staging s WHERE NOT ${blockSessionIsVisible(sql`s.host_session_id`)} AND (
      json_extract(s.payload,'$.after.blockKey') = ${blockKey} OR
      (json_extract(s.payload,'$.kind') = 'blockCurrent' AND json_extract(s.payload,'$.after.definition.key') = ${blockKey}) OR
      ${containsBlockTypeD1(sql`json_extract(s.payload,'$.after.document')`, blockKey)} OR
      ${containsBlockTypeD1(sql`json_extract(s.payload,'$.after.blockDocument')`, blockKey)} OR
      EXISTS (SELECT 1 FROM json_each(json_extract(s.payload,'$.after.definitionVersions')) p WHERE p.key = ${pin})
    )) ${templateDeps})`
  const [row] = await db.execute<{ safe: number }>(sql`SELECT ${query} AS safe`)
  if (row?.safe !== 1) throw new FieldsLifecycleError('corpus-drift', 'block purge has staged data or external references')
  return query
}

async function authorizeBlockPurgeTargets(context: FieldsContext, corpus: BlockCorpus) {
  const refs = new Map<string, EntityRef>()
  for (const entry of corpus.entries) {
    const ref = { entityType: entry.entityType, entityId: entry.section === 'reusable' ? entry.identity
      : String((entry.payload as Record<string, unknown>).entityId) }
    refs.set(JSON.stringify(ref), ref)
  }
  for (const ref of refs.values()) await assertFieldsAuthorized(context, 'delete', ref)
}

async function blockBackupPayload(db: FieldsReader, row: CurrentBlockRow, corpus: BlockCorpus,
  versions: readonly Record<string, unknown>[], context: FieldsContext): Promise<FieldsBackupPayload> {
  const blockKey = row.key
  const current = resolvedCurrent(row)
  const definition = parseDefinition(row.definition)
  const currentRevision = positiveInt(row.currentRevision, 'currentRevision')
  const revisions = await Promise.all(versions.map(async (candidate) => {
    const pinned = await parseBlockVersionRow({ ...candidate, blockKey } as BlockVersionRow)
    if (!['code','db','import'].includes(pinned.origin)) throw new FieldsLifecycleError('backup-invalid', 'invalid block revision origin')
    return { revision: positiveInt(pinned.revision,'revision'), canonicalHash: pinned.canonicalHash, definition: pinned.definition,
      createdAt: pinned.createdAt.toISOString(), origin: pinned.origin }
  }))
  if (!revisions.some(item => item.revision === currentRevision && item.canonicalHash === row.canonicalHash) ||
      row.canonicalHash !== await fieldsRequestHash(definition)) throw new FieldsLifecycleError('backup-invalid', 'block backup lacks the current definition revision')
  const history = [], documents = []
  for (const entry of corpus.entries) {
    const data = entry.payload as Record<string, unknown>
    if (entry.section === 'revision') history.push({ ...data, blockDocument: data.blockDocument ?? data.document })
    else documents.push({ ...data, section: entry.section, identity: entry.identity, entityType: entry.entityType })
  }
  const { projectBlockBackupData } = await import('./export.js')
  const data = await projectBlockBackupData(db, history, documents, context)
  return Object.freeze({ version: 1, blockDefinitions: [{ key: blockKey, definition, active: current.active,
    native: { version: current.version, currentRevision, revisions } }], ...data })
}

async function parseNativeBlockBackup(value: unknown, blockKey: string): Promise<NonNullable<FieldsBackupBlockDefinitionSnapshot['native']>> {
  const raw = object(value, 'block backup metadata')
  const version = positiveInt(raw.version, 'block backup version')
  const currentRevision = positiveInt(raw.currentRevision, 'block backup current revision')
  if (!Array.isArray(raw.revisions) || raw.revisions.length < 1 || raw.revisions.length > 5000) {
    throw new FieldsLifecycleError('backup-invalid', 'block backup immutable revisions are unavailable')
  }
  const revisions: Array<NonNullable<FieldsBackupBlockDefinitionSnapshot['native']>['revisions'][number]> = []
  let previous = 0
  for (const value of raw.revisions) {
    const row = object(value, 'block backup immutable revision')
    const revision = positiveInt(row.revision, 'block backup revision')
    const { origin } = row
    if (revision <= previous || (origin !== 'code' && origin !== 'db' && origin !== 'import')) {
      throw new FieldsLifecycleError('backup-invalid', 'block backup revision identity is malformed')
    }
    previous = revision
    const pinned = await parseBlockVersionRow({ blockKey, revision, definition: row.definition, origin,
      canonicalHash: string(row.canonicalHash, 'canonicalHash', 128), createdAt: string(row.createdAt, 'createdAt', 64) })
    revisions.push({ revision, definition: pinned.definition, canonicalHash: pinned.canonicalHash, origin,
      createdAt: pinned.createdAt.toISOString() })
  }
  if (!revisions.some(row => row.revision === currentRevision)) throw new FieldsLifecycleError('backup-invalid', 'block backup current pin is unavailable')
  return { version, currentRevision, revisions }
}

/** Export complete Block recovery data within the adopter's PostgreSQL snapshot. */
export async function exportFieldBlockBackup(db: FieldsReader, requestedKey: string, context: FieldsContext): Promise<FieldsBackupPayload> {
  const blockKey = key(requestedKey, 'blockKey')
  await assertFieldsAuthorized(context, 'manageDefinitions', definitionRef(blockKey))
  const current = await readCurrentBlock(db, blockKey)
  if (!current || current.block.origin === 'code') throw new FieldsLifecycleError('not-found', 'block backup is unavailable')
  const corpus = await blockCorpus(db, blockKey, true)
  await assertDefinitionMigration(context, corpus.entityTypes.length ? corpus.entityTypes : ['fields-definition'])
  const versions = await executeRows<Record<string, unknown>>(db, sql`SELECT revision, canonical_hash AS "canonicalHash", definition,
    origin, created_at AS "createdAt" FROM field_block_definition_versions WHERE block_key = ${blockKey} ORDER BY revision`)
  return blockBackupPayload(db, current.row, corpus, versions, context)
}

/** Export complete Block recovery data for a host-verified native D1 snapshot. */
export async function exportFieldBlockBackupD1(db: D1BlockReader, requestedKey: string, context: FieldsContext): Promise<FieldsBackupPayload> {
  const blockKey = key(requestedKey, 'blockKey')
  await assertFieldsAuthorized(context, 'manageDefinitions', definitionRef(blockKey))
  const registry = await readBlockRegistryEvidenceD1(db)
  const row = registry.rows.find(row => row.key === blockKey && row.origin !== 'code')
  if (!row) throw new FieldsLifecycleError('not-found', 'block backup is unavailable')
  const corpus = await blockCorpusD1(db, blockKey, registry.rows)
  await assertDefinitionMigration(context, corpus.entityTypes.length ? corpus.entityTypes : ['fields-definition'])
  const payload = await blockBackupPayload(db, row, corpus, corpus.versions, context)
  if (new TextEncoder().encode(JSON.stringify(payload)).byteLength > blockEvidenceLimit) throw new FieldsLifecycleError('capability-unavailable', 'block backup exceeds D1 capacity')
  return payload
}

function blockTokenEncode(payload: Record<string, FieldStorageValue>): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(payload)), hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return fieldsRequestHash(payload).then((digest) => `${hex}.${digest}`)
}
async function blockTokenDecode(token: string): Promise<Record<string, unknown>> {
  const match = /^([a-f0-9]+)\.([a-f0-9]{64})$/i.exec(token)
  if (!match || match[1]!.length % 2 || match[1]!.length > 128_000) throw new FieldsLifecycleError('validation', 'block impact token is invalid')
  let parsed: unknown
  try { parsed = JSON.parse(new TextDecoder().decode(new Uint8Array(match[1]!.match(/../g)!.map((pair) => Number.parseInt(pair, 16))))) as unknown } catch { throw new FieldsLifecycleError('validation', 'block impact token is invalid') }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed) || await fieldsRequestHash(parsed) !== match[2]!.toLowerCase()) throw new FieldsLifecycleError('validation', 'block impact token integrity check failed')
  return parsed as Record<string, unknown>
}
function strategyStorage(strategy: FieldBlockChangeStrategy): FieldStorageValue { return jsonValue(strategy, 'strategy') }
function strategyEqual(left: FieldBlockChangeStrategy, right: unknown): boolean { try { return JSON.stringify(strategyStorage(left)) === JSON.stringify(jsonValue(right, 'strategy')) } catch { return false } }
function blockChangeIncompatibilities(current: ResolvedFieldBlock, proposed: FieldBlockDefinition | null, corpus: BlockCorpus, strategy: FieldBlockChangeStrategy, deactivate: boolean, deleting: boolean, replacement?: ResolvedFieldBlock): readonly string[] {
  const output: string[] = []
  if (strategy.kind === 'reject' && (deactivate || deleting) && corpus.entries.length > 0) output.push('affected documents require an explicit retaining, mapping, or purge strategy')
  if (proposed) {
    const removedGroups = current.fieldGroupKeys.filter((groupKey) => !proposed.fieldGroupKeys.includes(groupKey))
    if (removedGroups.length && corpus.entries.length) output.push(`field groups removed while referenced: ${removedGroups.join(',')}`)
    if (current.supports?.innerBlocks === true && proposed.supports?.innerBlocks !== true && corpus.entries.length) output.push('innerBlocks support removed while documents remain')
    if (current.supports?.multiple !== false && proposed.supports?.multiple === false && corpus.entries.length) output.push('multiple support narrowed while documents remain')
  }
  if (strategy.kind === 'mapDefinition') {
    if (!replacement || !replacement.active) output.push('replacement block is missing or inactive')
    else {
      if (replacement.key === current.key) output.push('replacement block must differ from the source')
      if (JSON.stringify([...replacement.fieldGroupKeys].sort()) !== JSON.stringify([...current.fieldGroupKeys].sort())) output.push('replacement block field groups do not match the affected document namespaces')
      if (JSON.stringify(replacement.parent ?? []) !== JSON.stringify(current.parent ?? [])) output.push('replacement parent constraints differ from source')
      if (JSON.stringify(replacement.ancestor ?? []) !== JSON.stringify(current.ancestor ?? [])) output.push('replacement ancestor constraints differ from source')
      if ((replacement.supports?.innerBlocks === true) !== (current.supports?.innerBlocks === true)) output.push('replacement inner-block support differs from source')
      if (current.supports?.multiple !== false && replacement.supports?.multiple === false) output.push('replacement multiple-instance support narrows the source')
    }
    if (corpus.templateOwners.length) output.push('template references require an explicit template definition migration')
  }
  if (strategy.kind === 'purgeWithBackup' && corpus.templateOwners.length) output.push('template references must be removed or mapped before purge')
  return Object.freeze(output.sort())
}

function normalizeBlockStrategy(strategy: FieldBlockChangeStrategy): FieldBlockChangeStrategy {
  if (strategy.kind === 'reject' || strategy.kind === 'retainUnknown') return Object.freeze({ kind: strategy.kind })
  if (strategy.kind === 'mapDefinition') return Object.freeze({ kind: 'mapDefinition', replacementKey: key(strategy.replacementKey, 'strategy.replacementKey') })
  if (strategy.kind === 'purgeWithBackup') return Object.freeze({ kind: 'purgeWithBackup', backupId: string(strategy.backupId, 'strategy.backupId', 512) })
  throw new FieldsLifecycleError('validation', 'unknown block change strategy')
}
export async function previewFieldBlockChange(
  db: FieldsReader,
  context: FieldsContext,
  input: { key: string; expectedVersion: number; patch?: FieldBlockDefinitionPatch; deactivate?: boolean; delete?: boolean; strategy: FieldBlockChangeStrategy },
  options: { codeBlocks?: readonly CodeFieldBlock[] } = {},
): Promise<FieldBlockDefinitionImpact> {
  const blockKey = key(input.key, 'key')
  await assertFieldsAuthorized(context, 'manageDefinitions', definitionRef(blockKey))
  const current = await readCurrentBlock(db, blockKey)
  if (!current) throw new FieldsLifecycleError('not-found', 'block definition is unavailable')
  if (current.block.origin === 'code' || (options.codeBlocks ?? []).some((block) => block.key === blockKey)) {
    throw new FieldsLifecycleError('validation', 'code-owned block changes require registry reconciliation')
  }
  if (current.block.version !== input.expectedVersion) throw new FieldsLifecycleError('stale-version', 'block definition version changed')
  const deactivate = input.deactivate === true, deleting = input.delete === true
  if (!input.patch && !deactivate && !deleting) throw new FieldsLifecycleError('validation', 'block change must patch, deactivate, or delete')
  if (deactivate && deleting) throw new FieldsLifecycleError('validation', 'block change cannot deactivate and delete simultaneously')
  const proposed = input.patch ? normalizeDefinition({ ...current.block, ...input.patch, key: blockKey }) : null
  if (proposed) await assertGroupDependencies(db, proposed)
  if (proposed?.template && !deleting) {
    const rows = (await readCurrentRows(db)).map((row) => row.key === blockKey ? { ...row, definition: proposed } : row)
    await validateDefinitionTemplate(proposed, await resolveFieldBlockRows(db, rows, options.codeBlocks ?? []), context)
  }
  const strategy = normalizeBlockStrategy(input.strategy)
  const corpus = await blockCorpus(db, blockKey)
  const migration = await assertDefinitionMigration(context, corpus.entityTypes.length ? corpus.entityTypes : ['fields-definition'])
  const replacementCurrent = strategy.kind === 'mapDefinition' ? await readCurrentBlock(db, strategy.replacementKey) : null
  const normalizedIncompatibilities = blockChangeIncompatibilities(current.block, proposed, corpus, strategy, deactivate, deleting, replacementCurrent?.block)
  const payload: Record<string, FieldStorageValue> = Object.freeze({
    kind: 'field-block-change',
    blockKey,
    expectedVersion: current.block.version,
    authorizationPolicyVersion: migration.policyVersion,
    documentCorpusVersion: corpus.version,
    documentCorpusHash: corpus.hash,
    affectedDocuments: corpus.entries.length,
    affectedDefinitionVersions: corpus.affectedDefinitionVersions,
    entityTypes: Object.freeze(corpus.entityTypes),
    templateOwners: Object.freeze(corpus.templateOwners),
    proposedDefinition: proposed ? jsonValue(proposed, 'proposedDefinition') : null,
    deactivate,
    delete: deleting,
    strategy: strategyStorage(strategy),
    incompatibilities: Object.freeze(normalizedIncompatibilities),
  })
  return Object.freeze({
    token: await blockTokenEncode(payload),
    blockKey,
    expectedVersion: current.block.version,
    authorizationPolicyVersion: migration.policyVersion,
    documentCorpusVersion: corpus.version,
    documentCorpusHash: corpus.hash,
    affectedDocuments: corpus.entries.length,
    affectedDefinitionVersions: corpus.affectedDefinitionVersions,
    incompatibilities: normalizedIncompatibilities,
  })
}

interface NativeBlockChangePreview {
  readonly key: string
  readonly expectedVersion: number
  readonly patch?: FieldBlockDefinitionPatch
  readonly deactivate?: boolean
  readonly delete?: boolean
  readonly strategy: FieldBlockChangeStrategy
}

type NativeBlockStrategy = FieldBlockChangeStrategy

function nativeBlockStrategy(strategy: FieldBlockChangeStrategy): NativeBlockStrategy {
  if (strategy?.kind !== 'reject' && strategy?.kind !== 'retainUnknown' && strategy?.kind !== 'mapDefinition' && strategy?.kind !== 'purgeWithBackup') {
    throw new FieldsLifecycleError('capability-unavailable', 'native D1 changes require a compatible, retaining, or mapping strategy')
  }
  const permitted = strategy.kind === 'mapDefinition' ? ['kind', 'replacementKey'] : strategy.kind === 'purgeWithBackup' ? ['kind', 'backupId'] : ['kind']
  if (Object.keys(strategy).some(property => !permitted.includes(property))) throw new FieldsLifecycleError('validation', 'unknown native block strategy property')
  if (strategy.kind === 'mapDefinition') return Object.freeze({ kind: strategy.kind, replacementKey: key(strategy.replacementKey, 'strategy.replacementKey') })
  if (strategy.kind === 'purgeWithBackup') return Object.freeze({ kind: strategy.kind, backupId: string(strategy.backupId, 'strategy.backupId', 512) })
  return Object.freeze({ kind: strategy.kind })
}

async function describeBlockEditD1(db: D1BlockReader, current: NonNullable<Awaited<ReturnType<typeof readCurrentBlockD1>>>,
  proposed: FieldBlockDefinition, context: FieldsContext, code: readonly CodeFieldBlock[],
  intent: { deactivate: boolean; strategy: NativeBlockStrategy; deleting?: boolean }) {
  const { key: blockKey } = proposed
  const [registry, immutable, canonicalHash] = await Promise.all([
    readBlockRegistryEvidenceD1(db), currentBlockVersionEvidenceD1(db, current.row), fieldsRequestHash(proposed),
  ])
  const same = registry.rows.find(row => row.key === blockKey)
  if (JSON.stringify(same) !== JSON.stringify(current.row)) throw new FieldsLifecycleError('stale-version', 'block definition version changed')
  if (intent.deleting) validateDefinitionGraph(mergeCurrent(registry.rows.filter(row => row.key !== blockKey), code).blocks)
  const changed = canonicalHash !== current.row.canonicalHash
  const version = positiveInt(current.block.version + 1, 'nextVersion')
  const revision = positiveInt(immutable.revision + (changed ? 1 : 0), 'nextRevision')
  const candidate: CurrentBlockRow = { ...current.row, version, active: intent.deactivate ? 0 : current.row.active,
    currentRevision: revision, canonicalHash, definition: JSON.stringify(proposed) }
  const { strategy } = intent
  const replacement = strategy.kind === 'mapDefinition'
    ? registry.rows.find(row => row.key === strategy.replacementKey)
    : undefined
  const [dependencies, corpus, replacementRevision] = await Promise.all([
    intent.deleting || (intent.deactivate && !changed) ? [] : blockCandidateEvidenceD1(db, registry.rows, candidate, context, code),
    blockCorpusD1(db, blockKey, registry.rows),
    replacement ? currentBlockVersionEvidenceD1(db, replacement) : undefined,
  ])
  const registryHash = await fieldsRequestHash({ registry: registry.snapshot, immutable: immutable.snapshot,
    dependencies: dependencies.map(item => item.snapshot), code: [...code].sort((a, b) => a.key.localeCompare(b.key)),
    ...(replacementRevision ? { replacementRevision: replacementRevision.snapshot } : {}) })
  const replacementBlock = replacement ? resolvedCurrent(replacement) : undefined
  const incompatibilities = blockChangeIncompatibilities(current.block, intent.deleting ? null : proposed, corpus, intent.strategy,
    intent.deactivate, intent.deleting === true, replacementBlock)
  const mappingWrites = replacementBlock && replacementRevision && !incompatibilities.length
    ? blockMapWrites(corpus, blockKey, replacementBlock.key, replacementRevision.revision, new Date().toISOString())
    : []
  return { registry, immutable, dependencies, corpus, registryHash, incompatibilities, changed, revision, candidate,
    replacementRevision, mappingWrites }
}

/** Preview a compatible Block change or deactivation against the native D1 corpus. */
export async function previewFieldBlockChangeD1(db: D1BlockReader, context: FieldsContext, input: NativeBlockChangePreview,
  options: Pick<D1FieldBlockCreateInput, 'codeBlocks'> = {}): Promise<FieldBlockDefinitionImpact> {
  const blockKey = key(input.key, 'key')
  if (typeof input.expectedVersion !== 'number') throw new FieldsLifecycleError('validation', 'must be a positive safe integer', 'expectedVersion')
  const expectedVersion = positiveInt(input.expectedVersion, 'expectedVersion')
  const strategy = nativeBlockStrategy(input.strategy)
  const deactivate = input.deactivate === true
  const deleting = input.delete === true
  if ((deleting && (deactivate || strategy.kind !== 'purgeWithBackup')) ||
      (!deleting && !deactivate && (!input.patch || strategy.kind === 'retainUnknown'))) {
    throw new FieldsLifecycleError('capability-unavailable', 'native D1 Block changes require a compatible patch or deactivation')
  }
  if (input.patch !== undefined) assertBlockDefinitionProperties(input.patch, 'patch')
  const patch = { ...input.patch }
  await assertFieldsAuthorized(context, 'manageDefinitions', definitionRef(blockKey))
  if (strategy.kind === 'purgeWithBackup') await assertFieldsAuthorized(context, 'delete', definitionRef(blockKey))
  const code = normalizeBlockCodeSources(options.codeBlocks, blockKey)
  const current = await readCurrentBlockD1(db, blockKey)
  if (!current) throw new FieldsLifecycleError('not-found', 'block definition is unavailable')
  if (current.block.version !== expectedVersion) throw new FieldsLifecycleError('stale-version', 'block definition version changed')
  const proposed = normalizeDefinition({ ...current.block, ...(deleting ? {} : patch), key: blockKey })
  const { corpus, registryHash, incompatibilities } = await describeBlockEditD1(db, current, proposed, context, code, { deactivate, strategy, deleting })
  const entityTypes = corpus.entityTypes.length ? corpus.entityTypes : ['fields-definition']
  const { policyVersion: authorizationPolicyVersion } = await assertDefinitionMigration(context, entityTypes)
  if (strategy.kind === 'purgeWithBackup') {
    await authorizeBlockPurgeTargets(context, corpus)
    if (!incompatibilities.length) await blockPurgeSafetyD1(db, blockKey, corpus, deleting)
  }
  const details = { blockKey, expectedVersion, authorizationPolicyVersion, documentCorpusVersion: corpus.version,
    documentCorpusHash: corpus.hash, affectedDocuments: corpus.entries.length, affectedDefinitionVersions: corpus.affectedDefinitionVersions,
    incompatibilities }
  const payload: Record<string, FieldStorageValue> = {
    kind: strategy.kind === 'purgeWithBackup' ? 'field-block-purge-d1' : deactivate
      ? 'field-block-deactivation-d1' : strategy.kind === 'mapDefinition' ? 'field-block-mapping-d1' : 'field-block-compatible-d1',
    ...details, registryHash, entityTypes, proposedDefinition: jsonValue(proposed, 'proposedDefinition'),
  }
  if (deactivate || strategy.kind === 'mapDefinition') payload.strategy = strategy
  if (strategy.kind === 'purgeWithBackup') Object.assign(payload, { strategy, deactivate, deleting })
  const token = await blockTokenEncode(payload)
  if (token.length > 128_065) throw new FieldsLifecycleError('validation', 'block impact token exceeds D1 preparation capacity')
  return Object.freeze({ token, ...details })
}

/** Prepare an authorized compatible Block definition change or deactivation for a host-owned D1 batch. */
export async function prepareApplyFieldBlockChangeD1(db: D1BlockDb, context: FieldsContext,
  input: { impactToken: string; operationId: string; strategy: Exclude<FieldBlockChangeStrategy, { kind: 'purgeWithBackup' }> },
  options: D1FieldBlockChangeInput): Promise<D1PreparedContribution<ResolvedFieldBlock>>
export async function prepareApplyFieldBlockChangeD1(db: D1BlockDb, context: FieldsContext,
  input: { impactToken: string; operationId: string; strategy: FieldBlockChangeStrategy },
  options: D1FieldBlockChangeInput): Promise<D1PreparedContribution<ResolvedFieldBlock | null>>
export async function prepareApplyFieldBlockChangeD1(db: D1BlockDb, context: FieldsContext,
  input: { impactToken: string; operationId: string; strategy: FieldBlockChangeStrategy },
  options: D1FieldBlockChangeInput): Promise<D1PreparedContribution<ResolvedFieldBlock | null>> {
  const strategy = nativeBlockStrategy(input.strategy)
  const operationId = string(input.operationId, 'operationId', 256)
  const token = await blockTokenDecode(input.impactToken)
  const purge = token.kind === 'field-block-purge-d1'
  const deactivate = token.kind === 'field-block-deactivation-d1' || (purge && token.deactivate === true)
  const deleting = purge && token.deleting === true
  const mapping = token.kind === 'field-block-mapping-d1'
  if ((!purge && !deactivate && !mapping && token.kind !== 'field-block-compatible-d1') || (purge !== (strategy.kind === 'purgeWithBackup')) ||
      (mapping && strategy.kind !== 'mapDefinition') || (deactivate && deleting) ||
      !Array.isArray(token.entityTypes) || !token.entityTypes.length ||
      typeof token.expectedVersion !== 'number') throw new FieldsLifecycleError('validation', 'block impact token has wrong operation kind')
  if (!strategyEqual(strategy, purge || deactivate || mapping ? token.strategy : { kind: 'reject' })) {
    throw new FieldsLifecycleError('operation-conflict', 'block strategy differs from preview')
  }
  const blockKey = key(token.blockKey, 'blockKey')
  const proposed = parsedTokenDefinition(token.proposedDefinition, blockKey)
  if (!proposed) throw new FieldsLifecycleError('validation', 'block impact token has no proposed definition')
  const authorized = await assertFieldsAuthorized(context, 'manageDefinitions', definitionRef(blockKey))
  if (purge) await assertFieldsAuthorized(context, 'delete', definitionRef(blockKey))
  const code = normalizeBlockCodeSources(options.codeBlocks, blockKey)
  const entityTypes = Object.freeze(token.entityTypes.map((item, index) => string(item, `entityTypes.${index}`, 256)))
  const { policyVersion } = await assertDefinitionMigration(context, entityTypes)
  if (policyVersion !== token.authorizationPolicyVersion) throw new FieldsLifecycleError('corpus-drift', 'authorization policy changed since preview')
  const authority = await blockAuthorityD1(db, blockKey, options, { definition: proposed, entityTypes, policyVersion })
  const requestHash = await fieldsRequestHash({ impactToken: input.impactToken, strategy })
  const command = { operationId, kind: 'fields:d1-apply-field-block-change' as const, requestHash, authorized, authority }
  const receipt = await readBlockDefinitionReceiptD1(db, operationId)
  if (receipt && deleting) {
    assertReceiptReplay(receipt, { kind: command.kind, requestHash, context: authorized })
    const result = parseJson(receipt.result, 'block receipt')
    if (JSON.stringify(result) !== JSON.stringify({ deleted: true, key: blockKey })) throw new FieldsLifecycleError('integrity', 'committed deletion receipt is malformed')
    const evidence = prepareBlockEvidenceD1(db, sql`EXISTS (SELECT 1 FROM fields_operation_receipts WHERE operation_id=${operationId}
      AND kind=${receipt.kind} AND principal_scope=${receipt.principalScope} AND request_hash=${requestHash} AND result=${receipt.result} AND created_at=${receipt.createdAt})`)
    return Object.freeze({ items: Object.freeze([evidence, ...authority] as const), result: null })
  }
  const current = await readCurrentBlockD1(db, blockKey)
  if (!current) throw new FieldsLifecycleError('not-found', 'block definition is unavailable')
  if (receipt) return prepareBlockDefinitionReplayD1(db, blockKey, command, current, receipt)
  if (current.block.version !== token.expectedVersion) throw new FieldsLifecycleError('stale-version', 'block definition version changed')

  const { registry, immutable, dependencies, corpus, registryHash, incompatibilities, changed, revision, candidate,
    replacementRevision, mappingWrites } =
    await describeBlockEditD1(db, current, proposed, context, code, { deactivate, strategy, deleting })
  const scope = corpus.entityTypes.length ? corpus.entityTypes : ['fields-definition']
  if (token.documentCorpusVersion !== corpus.version || token.documentCorpusHash !== corpus.hash || token.registryHash !== registryHash ||
      token.affectedDocuments !== corpus.entries.length || token.affectedDefinitionVersions !== corpus.affectedDefinitionVersions ||
      JSON.stringify(scope) !== JSON.stringify(entityTypes) || JSON.stringify(incompatibilities) !== JSON.stringify(token.incompatibilities)) {
    throw new FieldsLifecycleError('corpus-drift', 'block compatibility evidence changed since preview')
  }
  if (incompatibilities.length) throw new FieldsLifecycleError('validation', incompatibilities.join(', '))
  const guard = prepareBlockEvidenceD1(db, sql`${registry.matches} AND ${noBlockDefinitionReceipt(operationId)}`)
  const evidence = [immutable, ...dependencies, ...corpus.evidence, ...(replacementRevision ? [replacementRevision] : [])]
    .map(({ matches }) => prepareBlockEvidenceD1(db, matches))
  const purgeItems = strategy.kind === 'purgeWithBackup'
    ? await prepareBlockPurgeD1(db, current.row, corpus, deleting, input.impactToken, strategy, policyVersion, command, context, options.purgeEffects) : []
  if (deleting) {
    const remove = db.prepare(sql`DELETE FROM field_block_definitions WHERE key=${blockKey} AND version=${current.block.version}`)
    const record = db.prepare(fieldsReceiptWrite({ operationId, kind: command.kind, context: authorized, requestHash,
      result: { deleted: true, key: blockKey } }))
    const items = Object.freeze([guard, ...evidence, ...authority, ...purgeItems, remove, db.prepare(d1AssertPreviousChanges(1)), record] as const)
    if (items.length > 50) throw new FieldsLifecycleError('capability-unavailable', 'block purge exceeds D1 batch capacity')
    return Object.freeze({ items, result: null })
  }
  const now = new Date().toISOString()
  const update = db.prepare(sql`UPDATE field_block_definitions SET version = ${candidate.version}, active = ${candidate.active}, current_revision = ${revision},
    canonical_hash = ${candidate.canonicalHash}, definition = ${JSON.stringify(proposed)}, updated_at = ${now}
    WHERE key = ${blockKey} AND version = ${current.block.version}`)
  const wrote = db.prepare(d1AssertPreviousChanges(1))
  const retain = changed ? [db.prepare(insertBlockVersion(proposed, revision, candidate.canonicalHash, now))] : []
  const result = resolvedCurrent(candidate)
  const receiptWrite = blockDefinitionReceiptWriteD1(db, command, result, revision, candidate.canonicalHash)
  const items = Object.freeze([guard, ...evidence, ...authority, ...purgeItems, ...mappingWrites.map(statement => db.prepare(statement)),
    update, wrote, ...retain, receiptWrite] as const)
  if (items.length > 900) throw new FieldsLifecycleError('capability-unavailable', 'block change exceeds D1 batch capacity')
  return Object.freeze({ items, result })
}

function definitionVersionMapAfterMap(value: unknown, from: string, to: string, revision: number): Readonly<Record<string, number>> {
  const source = parseDefinitionVersions(value), output: Record<string, number> = { ...source }
  if (output[`block:${from}`] !== undefined) delete output[`block:${from}`]
  const prior = output[`block:${to}`]
  if (prior !== undefined && prior !== revision) throw new FieldsLifecycleError('integrity', 'mapping would mix replacement block revisions')
  output[`block:${to}`] = revision
  return Object.freeze(output)
}
function blockMapWrites(corpus: BlockCorpus, from: string, to: string, revision: number, stamp: string): SQLWrapper[] {
  const statements: SQLWrapper[] = []
  for (const entry of corpus.entries) {
    if (entry.section === 'revision') continue
    const payload = entry.payload as Record<string, unknown>
    const document = normalizeDocument(parseJson(payload.document, 'block corpus document'), DEFAULT_BLOCK_POLICY)
    const mapped = transformDocumentType(document, from, to, revision)
    const versions = definitionVersionMapAfterMap(payload.definitionVersions, from, to, revision)
    collectDefinitionVersions(mapped)
    if (entry.section === 'current') {
      const entityId = String(payload.entityId)
      statements.push(sql`UPDATE field_block_documents SET document = ${JSON.stringify(mapped)}, definition_versions = ${JSON.stringify(versions)}, version = version + 1, updated_at = ${stamp} WHERE entity_type = ${entry.entityType} AND entity_id = ${entityId}`)
    } else {
      statements.push(sql`UPDATE field_reusable_blocks SET document = ${JSON.stringify(mapped)}, definition_versions = ${JSON.stringify(versions)}, version = version + 1, updated_at = ${stamp} WHERE id = ${entry.identity}`)
    }
  }
  return statements
}
async function applyBlockMap(tx: FieldsTransaction, corpus: BlockCorpus, from: string, replacement: { block: ResolvedFieldBlock; row: CurrentBlockRow }): Promise<void> {
  const writes = blockMapWrites(corpus, from, replacement.block.key, Number(replacement.row.currentRevision), new Date().toISOString())
  for (const statement of writes) await tx.execute(statement)
}
async function prepareBlockPurgeD1(db: D1BlockDb, current: CurrentBlockRow, corpus: Awaited<ReturnType<typeof blockCorpusD1>>,
  deleting: boolean, impactToken: string, strategy: Extract<FieldBlockChangeStrategy, { kind: 'purgeWithBackup' }>,
  policyVersion: string, command: D1BlockDefinitionCommand, context: FieldsContext, effects: D1FieldBlockChangeInput['purgeEffects']) {
  if (!effects) throw new FieldsLifecycleError('backup-invalid', 'block purge requires prepared immutable backup evidence')
  const blockKey = current.key
  await authorizeBlockPurgeTargets(context, corpus)
  const safety = await blockPurgeSafetyD1(db, blockKey, corpus, deleting)
  const { reader, prepareGuards } = observeBackupRestoreD1(db)
  await blockGroupDependencyEvidenceD1(reader, parseDefinition(current.definition))
  const payload = await blockBackupPayload(reader, current, corpus, corpus.versions, context)
  const byteCount = new TextEncoder().encode(JSON.stringify(payload)).byteLength
  if (byteCount > blockEvidenceLimit) throw new FieldsLifecycleError('capability-unavailable', 'block backup exceeds D1 capacity')
  const counts = Object.freeze({ documents: corpus.entries.length, definitionVersions: corpus.affectedDefinitionVersions })
  const scopeHash = await fieldsRequestHash({ definitionKind: 'block', definitionKey: blockKey, strategy,
    authorizationPolicyVersion: policyVersion, corpusVersion: corpus.version, corpusHash: corpus.hash,
    previewToken: impactToken, affectedCounts: counts })
  const verification = { backupId: strategy.backupId, expectedScopeHash: scopeHash, corpusVersion: corpus.version, corpusHash: corpus.hash, counts }
  const preparer = Object.freeze({ prepare: db.prepare.bind(db) })
  const prepared = await effects.prepareBackup(preparer, { ...verification, blockKey, payload })
  const backup = verifyFieldsBackupManifest(verification, prepared?.manifest)
  if (backup.byteCount !== byteCount || !prepared.items?.length) throw new FieldsLifecycleError('backup-invalid', 'block purge requires exact backup bytes and witness')
  const event: FieldsDestructiveEvent = Object.freeze({ operationId: command.operationId, principalId: command.authorized.principal.id,
    definitionKind: 'block', definitionKey: blockKey, strategy, authorizationPolicyVersion: policyVersion, corpusVersion: corpus.version,
    corpusHash: corpus.hash, previewToken: impactToken, affectedCounts: counts, backup })
  const [audit, outbox] = await Promise.all([effects.prepareAudit(preparer, event), effects.prepareOutbox(preparer, event)])
  if (!audit?.length || !outbox?.length) throw new FieldsLifecycleError('capability-unavailable', 'block purge requires prepared audit and outbox')
  const targets = blockBackupTargets(corpus)
  const writes = []
  if (targets.current.length) writes.push(db.prepare(sql`DELETE FROM field_block_documents WHERE (entity_type,entity_id) IN ${blockRefs(targets.current)}`),
    db.prepare(d1AssertPreviousChanges(targets.current.length)))
  if (targets.reusable.length) writes.push(db.prepare(sql`DELETE FROM field_reusable_blocks WHERE id IN ${blockIds(targets.reusable)}`),
    db.prepare(d1AssertPreviousChanges(targets.reusable.length)))
  if (targets.revisions.length) writes.push(db.prepare(sql`DELETE FROM field_revisions WHERE id IN ${blockIds(targets.revisions)}`),
    db.prepare(d1AssertPreviousChanges(targets.revisions.length)))
  if (deleting) writes.push(db.prepare(sql`DELETE FROM field_block_definition_versions WHERE block_key=${blockKey}`),
    db.prepare(d1AssertPreviousChanges(corpus.affectedDefinitionVersions)))
  return [prepareBlockEvidenceD1(db, safety), ...prepareGuards(), ...prepared.items, ...writes, ...audit, ...outbox]
}

async function readBlockRestoreSource(db: D1BlockReader, requestedKey: string, requestedId: string,
  context: FieldsContext, input: D1FieldBlockBackupRestoreSource) {
  const blockKey = key(requestedKey, 'blockKey'), backupId = string(requestedId, 'backupId', 512)
  const authorized = await assertFieldsAuthorized(context, 'manageDefinitions', definitionRef(blockKey))
  const codeBlocks = normalizeBlockCodeSources(input.codeBlocks, blockKey)
  const { manifest: stored, payload: raw } = await input.readBackup(db, blockKey, backupId)
  const bytes = new TextEncoder().encode(JSON.stringify(raw)).byteLength
  if (bytes > blockEvidenceLimit || !stored?.itemCounts || Object.keys(stored.itemCounts).length !== 2) {
    throw new FieldsLifecycleError('backup-invalid', 'block backup manifest is malformed')
  }
  const payload = await parseFieldsBackupPayload(raw)
  const [block] = payload.blockDefinitions ?? []
  const native = block?.native
  if (payload.blockDefinitions?.length !== 1 || block?.key !== blockKey || !native || payload.values || payload.groupDefinitions || payload.optionsDefinitions ||
      native.revisions.find(item => item.revision === native.currentRevision)?.canonicalHash !== await fieldsRequestHash(block.definition)) {
    throw new FieldsLifecycleError('backup-invalid', 'block backup lacks the requested definition and exact immutable history')
  }
  const { blockDocuments = [], reusableBlocks = [], revisions = [] } = payload
  const counts = { documents: blockDocuments.length + reusableBlocks.length + revisions.length, definitionVersions: native.revisions.length }
  const manifest = verifyFieldsBackupManifest({ backupId, counts,
    expectedScopeHash: string(stored.scopeHash, 'scopeHash', 512), corpusVersion: string(stored.corpusVersion, 'corpusVersion', 512),
    corpusHash: string(stored.corpusHash, 'corpusHash', 512) }, stored)
  if (bytes !== manifest.byteCount) throw new FieldsLifecycleError('backup-invalid', 'block backup bytes changed')
  const references = (document: FieldStorageValue | undefined) => document !== undefined &&
    documentReferencesType(normalizeDocument(document, DEFAULT_BLOCK_POLICY), blockKey)
  if ([...blockDocuments, ...reusableBlocks].some(row => !row.native || !references(row.document)) ||
      revisions.some(row => !references(row.blockDocument))) {
    throw new FieldsLifecycleError('backup-invalid', 'block backup contains an incomplete or unrelated document')
  }
  const refs = new Map<string, EntityRef>()
  for (const { ref } of [...blockDocuments, ...revisions]) refs.set(JSON.stringify(ref), ref)
  for (const { id } of reusableBlocks) {
    const ref = { entityType: 'reusableBlock', entityId: id }
    refs.set(JSON.stringify(ref), ref)
  }
  const { policyVersion } = await assertDefinitionMigration(context, refs.size ? [...refs.values()].map(ref => ref.entityType) : ['fields-definition'])
  for (const ref of refs.values()) await assertFieldsAuthorized(context, 'write', ref)
  return { blockKey, block, native, manifest, payload, raw, authorized, policyVersion, codeBlocks, blockDocuments, reusableBlocks, revisions }
}

type BlockRestoreSource = Awaited<ReturnType<typeof readBlockRestoreSource>>

async function blockRestoreDestinationD1(db: D1BlockReader, source: BlockRestoreSource) {
  const { blockKey, blockDocuments, reusableBlocks, revisions, native, manifest, raw, policyVersion } = source
  const currentRefs = blockRefs(blockDocuments.map(({ ref }) => [ref.entityType, ref.entityId]))
  const reusableIds = blockIds(reusableBlocks.map(row => row.id))
  const revisionIds = blockIds(revisions.map(row => row.id))
  const [row] = await db.execute<{ safe: number }>(sql`SELECT
    NOT EXISTS (SELECT 1 FROM field_block_documents WHERE (entity_type,entity_id) IN ${currentRefs}) AND
    NOT EXISTS (SELECT 1 FROM field_reusable_blocks WHERE id IN ${reusableIds}) AND
    NOT EXISTS (SELECT 1 FROM field_revisions WHERE id IN ${revisionIds}) AND
    NOT EXISTS (SELECT 1 FROM field_block_definitions d WHERE d.key = ${blockKey} AND NOT ${blockSessionIsVisible(sql`d.host_session_id`)}) AND
    NOT EXISTS (SELECT 1 FROM field_block_definition_versions d WHERE d.block_key = ${blockKey} AND NOT ${blockSessionIsVisible(sql`d.host_session_id`)}) AND
    NOT EXISTS (SELECT 1 FROM fields_import_staging s WHERE NOT ${blockSessionIsVisible(sql`s.host_session_id`)} AND (
      json_extract(s.payload,'$.after.blockKey') = ${blockKey} OR
      (json_extract(s.payload,'$.kind') = 'blockCurrent' AND json_extract(s.payload,'$.after.definition.key') = ${blockKey}) OR
      (s.section = 'blockDocuments' AND (json_extract(s.payload,'$.after.sourceRef.entityType'),json_extract(s.payload,'$.after.sourceRef.entityId')) IN ${currentRefs}) OR
      (s.section = 'revisions' AND json_extract(s.payload,'$.after.destinationRevisionId') IN ${revisionIds})
    )) AS safe`)
  if (row?.safe !== 1) throw new FieldsLifecycleError('corpus-drift', 'block backup destination has newer or staged data')
  const registry = await readBlockRegistryEvidenceD1(db)
  const current = registry.rows.find(row => row.key === blockKey)
  if (current?.origin === 'code') throw new FieldsLifecycleError('validation', 'effective block key is owned by code', blockKey)
  if (current) await currentBlockVersionEvidenceD1(db, current)
  const snapshot = await readBlockEvidenceD1(db, blockCorpusQueriesD1(blockKey).versions, 'restore versions')
  const present = parseJson(snapshot ?? '[]', 'restore versions') as Record<string, unknown>[]
  const retained = new Map<number, FieldBlockDefinitionVersion>()
  for (const row of present) {
    const version = await parseBlockVersionRow({ ...row, blockKey } as BlockVersionRow)
    const backed = native.revisions.find(item => item.revision === version.revision)
    if (backed && (backed.canonicalHash !== version.canonicalHash || backed.createdAt !== version.createdAt.toISOString() || backed.origin !== version.origin)) {
      throw new FieldsLifecycleError('corpus-drift', 'block backup would replace a different immutable revision')
    }
    retained.set(version.revision, version)
  }
  const hash = await fieldsRequestHash({ current: current ?? null, versions: snapshot, manifest, raw, policyVersion,
    registry: registry.snapshot, codeBlocks: [...source.codeBlocks].sort((a, b) => a.key.localeCompare(b.key)) })
  return { hash, current, retained, registry }
}

async function blockRestoreWritesD1(db: D1BlockReader, source: BlockRestoreSource, destination: Awaited<ReturnType<typeof blockRestoreDestinationD1>>, now: string) {
  const { blockKey, block, native, codeBlocks, blockDocuments, reusableBlocks, authorized } = source
  const { current, retained, registry } = destination
  const version = positiveInt(Math.max(native.version, Number(current?.version ?? 0)) + 1, 'next block version')
  const revision = positiveInt(Math.max(...retained.keys(), ...native.revisions.map(row => row.revision)) + 1, 'next block revision')
  const definition = JSON.stringify(block.definition)
  const canonicalHash = await fieldsRequestHash(block.definition)
  const candidate: CurrentBlockRow = { key: blockKey, version, origin: 'db', active: block.active, currentRevision: revision,
    canonicalHash, definition, shadowedDbVersion: null }
  await blockCandidateEvidenceD1(db, registry.rows, candidate, authorized, codeBlocks)
  const registryBase = await resolveFieldBlocks(db, { codeBlocks })
  const blocks = new Map(registryBase.blocks)
  blocks.set(blockKey, resolvedCurrent(candidate))
  const currentRevisions = new Map(registryBase.currentRevisions)
  currentRevisions.set(blockKey, revision)
  const saved = new Map<number, FieldBlockDefinitionVersion>(
    native.revisions.map(row => [row.revision, { ...row, blockKey, createdAt: new Date(row.createdAt) }]))
  saved.set(revision, { blockKey, revision, canonicalHash, definition: block.definition, createdAt: new Date(now), origin: 'db' })
  const resolver: FieldBlockDefinitionResolver = {
    async resolve(key, pin) { return (key === blockKey ? saved.get(pin) : undefined) ?? registryBase.definitions.resolve(key, pin) },
  }
  const restoredRegistry = attachRegistryReader({ blocks, currentRevisions, definitions: resolver, version: registryBase.version }, db)
  const savedReusable = new Map(reusableBlocks.map(row => [row.id, row]))
  const storedReusable = createReusableBlockResolver(db)
  const reusable: ReusableBlockResolver = {
    async resolve(id, context) {
      const row = savedReusable.get(id)
      if (!row) return storedReusable.resolve(id, context)
      return row.deletedAt ? null : { document: normalizeDocument(row.document, DEFAULT_BLOCK_POLICY), version: row.native!.version }
    },
  }
  const validateDocument = async (document: FieldStorageValue) => {
    await validateBlockDocument(normalizeDocument(document, DEFAULT_BLOCK_POLICY), restoredRegistry, reusable, authorized,
      { ...DEFAULT_BLOCK_POLICY, allowUnknownPreserved: true })
  }
  for (const row of [...blockDocuments, ...reusableBlocks]) {
    await requireRestoredDefinitionVersions(db, row.definitionVersions, resolver.resolve)
    await validateDocument(row.document)
  }
  const history = native.revisions.filter(row => !retained.has(row.revision))
  const writes = [insertBackupRestoreRows('field_block_definition_versions', ['block_key','revision','canonical_hash','definition','origin','created_at'],
    [...history.map(row => [blockKey, row.revision, row.canonicalHash, JSON.stringify(row.definition), row.origin, row.createdAt]),
      [blockKey, revision, canonicalHash, definition, 'db', now]])]
  writes.push(current ? sql`UPDATE field_block_definitions SET origin='db',version=${version},active=${block.active},current_revision=${revision},
    canonical_hash=${canonicalHash},definition=${definition},shadowed_db_version=NULL,host_session_id=NULL,updated_at=${now}
    WHERE key=${blockKey} AND version=${current.version}` : sql`INSERT INTO field_block_definitions
    (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at)
    VALUES (${blockKey},'db',${version},${block.active},${revision},${canonicalHash},${definition},${now},${now})`)
  writes.push(d1AssertPreviousChanges(1).getSQL())
  if (blockDocuments.length) writes.push(insertBackupRestoreRows('field_block_documents',
    ['entity_type','entity_id','version','document','definition_versions','parent_revision_id','updated_by','updated_at'],
    blockDocuments.map(row => [row.ref.entityType,row.ref.entityId,row.native!.version,JSON.stringify(row.document),
      JSON.stringify(row.definitionVersions),row.parentRevisionId,row.native!.updatedBy,row.native!.updatedAt])))
  if (reusableBlocks.length) writes.push(insertBackupRestoreRows('field_reusable_blocks',
    ['id','version','document','definition_versions','deleted_at','updated_by','updated_at'],
    reusableBlocks.map(row => [row.id,row.native!.version,JSON.stringify(row.document),JSON.stringify(row.definitionVersions),
      row.deletedAt ?? null,row.native!.updatedBy,row.native!.updatedAt])))
  writes.push(...await backupRestoreDataD1(db, source.payload, authorized, { validateDocument, resolveBlockVersion: resolver.resolve }))
  return { writes, revision, canonicalHash }
}

/** Preview an authorized recovery from a complete native Block backup. */
export async function previewFieldBlockBackupRestoreD1(db: D1BlockReader, blockKey: string, backupId: string,
  context: FieldsContext, input: D1FieldBlockBackupRestoreSource): Promise<Omit<FieldsBackupRestoreResult, 'operationId'>> {
  const source = await readBlockRestoreSource(db, blockKey, backupId, context, input)
  const { hash: destinationCorpusHash } = await blockRestoreDestinationD1(db, source)
  return Object.freeze({ manifestId: source.manifest.id, destinationCorpusHash, restoredCounts: restoredPayloadCounts(source.payload) })
}

/** Prepare a same-site Block restore for the adopter's authorized native D1 batch. */
export async function prepareRestoreFieldBlockBackupD1(db: D1BlockDb, blockKey: string, backupId: string,
  destinationCorpusHash: string, context: FieldsContext, input: D1FieldBlockBackupRestoreInput): Promise<D1PreparedContribution<FieldsBackupRestoreResult>> {
  const operationId = string(input.operationId, 'operationId', 256)
  if (!/^[a-f0-9]{64}$/.test(destinationCorpusHash)) throw new FieldsLifecycleError('validation', 'invalid block restore destination hash')
  const { reader, verifyBackup, contribute } = observeBackupRestoreD1(db)
  const source = await readBlockRestoreSource(reader, blockKey, backupId, context, { ...input, readBackup: verifyBackup(input.readBackup) })
  const { authorized, manifest, policyVersion, raw, payload } = source
  const kind = 'fields:d1-restore-block-backup'
  const requestHash = await fieldsRequestHash({ blockKey: source.blockKey, manifest, raw, destinationCorpusHash })
  const restoredCounts = restoredPayloadCounts(payload)
  const result = Object.freeze({ operationId, manifestId: manifest.id, destinationCorpusHash, restoredCounts })
  const prepare = Object.freeze({ prepare: db.prepare.bind(db) })
  const authority = await input.prepareAuthority(prepare, source.blockKey, policyVersion)
  if (!Array.isArray(authority) || !authority.length) throw new FieldsLifecycleError('capability-unavailable', 'block restore requires prepared authority')
  const receipt = await readFieldsReceipt(reader, operationId)
  if (receipt) {
    assertReceiptReplay(receipt, { kind, context: authorized, requestHash })
    const recorded = object(receipt.result, 'block restore receipt')
    const pin = await blockVersionEvidenceD1(reader, source.blockKey, positiveInt(recorded.revision, 'restore receipt revision'))
    if (!pin.version || pin.version.canonicalHash !== recorded.canonicalHash || await fieldsRequestHash(recorded.result) !== await fieldsRequestHash(result)) {
      throw new FieldsLifecycleError('integrity', 'committed block restore receipt is unavailable')
    }
    return contribute(result, authority, [])
  }
  const destination = await blockRestoreDestinationD1(reader, source)
  if (destination.hash !== destinationCorpusHash) throw new FieldsLifecycleError('corpus-drift', 'block backup destination changed')
  const { writes, revision, canonicalHash } = await blockRestoreWritesD1(reader, source, destination, new Date().toISOString())
  const event: FieldsBackupRestoreEvent = Object.freeze({ kind: 'backupRestored', operationId, principalId: authorized.principal.id,
    authorizationPolicyVersion: policyVersion, manifest, destinationCorpusHash, restoredCounts })
  const [audit, outbox] = await Promise.all([input.prepareAudit(prepare, event), input.prepareOutbox(prepare, event)])
  if (!audit?.length || !outbox?.length) throw new FieldsLifecycleError('capability-unavailable', 'block restore requires prepared audit and outbox')
  const record = fieldsReceiptWrite({ operationId, kind, context: authorized, requestHash,
    result: { result, revision, canonicalHash } })
  return contribute(result, authority, [...writes, record], [...audit, ...outbox])
}

async function purgeBlockCorpus(tx: FieldsTransaction, corpus: BlockCorpus): Promise<void> {
  for (const entry of corpus.entries) {
    const payload = entry.payload as Record<string, unknown>
    if (entry.section === 'current') await tx.execute(sql`DELETE FROM field_block_documents WHERE entity_type = ${entry.entityType} AND entity_id = ${String(payload.entityId)}`)
    else if (entry.section === 'reusable') await tx.execute(sql`DELETE FROM field_reusable_blocks WHERE id = ${entry.identity}`)
    else await tx.execute(sql`DELETE FROM field_revisions WHERE id = ${entry.identity}`)
  }
}
function parsedTokenDefinition(value: unknown, blockKey: string): FieldBlockDefinition | null {
  if (value === null) return null
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new FieldsLifecycleError('validation', 'block impact token contains invalid proposed definition')
  const definition = normalizeDefinition(value as unknown as FieldBlockDefinition)
  if (definition.key !== blockKey) throw new FieldsLifecycleError('validation', 'block impact token definition key mismatch')
  return definition
}

export async function applyFieldBlockChange(
  tx: FieldsTransaction,
  context: FieldsContext,
  input: { impactToken: string; operationId: string; strategy: FieldBlockChangeStrategy },
  options: { codeBlocks?: readonly CodeFieldBlock[]; destructive?: FieldsDestructiveDependencies },
): Promise<ResolvedFieldBlock | null> {
  assertActiveFieldsTransaction(tx)
  const token = await blockTokenDecode(input.impactToken)
  if (token.kind !== 'field-block-change' || typeof token.blockKey !== 'string') {
    throw new FieldsLifecycleError('validation', 'block impact token has wrong operation kind')
  }
  const blockKey = key(token.blockKey, 'blockKey')
  const strategy = normalizeBlockStrategy(input.strategy)
  if (!strategyEqual(strategy, token.strategy)) throw new FieldsLifecycleError('operation-conflict', 'block strategy differs from preview')

  const authorized = await assertFieldsAuthorized(context, 'manageDefinitions', definitionRef(blockKey))
  const entityTypes = Array.isArray(token.entityTypes)
    ? token.entityTypes.map((value, index) => string(value, `entityTypes.${index}`, 256))
    : []
  const migration = await assertDefinitionMigration(context, entityTypes.length ? entityTypes : ['fields-definition'])
  if (token.authorizationPolicyVersion !== migration.policyVersion) throw new FieldsLifecycleError('corpus-drift', 'authorization policy changed since preview')

  const requestHash = await fieldsRequestHash({
    impactToken: input.impactToken,
    strategy,
    codeKeys: (options.codeBlocks ?? []).map((block) => block.key).sort(),
  })
  const replay = await readFieldsReceipt(tx, input.operationId)
  if (replay) {
    assertReceiptReplay(replay, { kind: 'fields:apply-block-change', context: authorized, requestHash })
    const current = await readCurrentBlock(tx, blockKey)
    return current?.block ?? null
  }

  const current = await readCurrentBlock(tx, blockKey)
  if (!current) throw new FieldsLifecycleError('not-found', 'block definition is unavailable')
  if (current.block.origin === 'code' || (options.codeBlocks ?? []).some((block) => block.key === blockKey)) {
    throw new FieldsLifecycleError('validation', 'code-owned block changes require registry reconciliation')
  }
  if (Number(token.expectedVersion) !== current.block.version) throw new FieldsLifecycleError('stale-version', 'block definition version changed')

  const corpus = await blockCorpus(tx, blockKey)
  if (
    token.documentCorpusVersion !== corpus.version
    || token.documentCorpusHash !== corpus.hash
    || Number(token.affectedDocuments) !== corpus.entries.length
    || Number(token.affectedDefinitionVersions) !== corpus.affectedDefinitionVersions
  ) throw new FieldsLifecycleError('corpus-drift', 'block document corpus changed since preview')
  if (JSON.stringify([...corpus.entityTypes].sort()) !== JSON.stringify([...entityTypes].sort())) {
    throw new FieldsLifecycleError('corpus-drift', 'block corpus authorization scope changed since preview')
  }

  const proposed = parsedTokenDefinition(token.proposedDefinition, blockKey)
  const deactivate = token.deactivate === true
  const deleting = token.delete === true
  const replacement = strategy.kind === 'mapDefinition' ? await readCurrentBlock(tx, strategy.replacementKey) : null
  const normalizedIncompatibilities = blockChangeIncompatibilities(current.block, proposed, corpus, strategy, deactivate, deleting, replacement?.block)
  const tokenIncompatibilities = Array.isArray(token.incompatibilities) ? token.incompatibilities.map(String).sort() : []
  if (JSON.stringify(normalizedIncompatibilities) !== JSON.stringify(tokenIncompatibilities)) {
    throw new FieldsLifecycleError('corpus-drift', 'block compatibility facts changed since preview')
  }
  if (normalizedIncompatibilities.length > 0) throw new FieldsLifecycleError('validation', normalizedIncompatibilities.join('; '))

  if (strategy.kind === 'purgeWithBackup') {
    if (!options.destructive) throw new FieldsLifecycleError('backup-invalid', 'destructive dependencies are required')
    const counts = Object.freeze({ documents: corpus.entries.length, definitionVersions: corpus.affectedDefinitionVersions })
    const scopeHash = await fieldsRequestHash({
      definitionKind: 'block', definitionKey: blockKey, strategy,
      authorizationPolicyVersion: migration.policyVersion,
      corpusVersion: corpus.version, corpusHash: corpus.hash,
      previewToken: input.impactToken, affectedCounts: counts,
    })
    const backup = await verifyFieldsBackup(tx, {
      backupId: strategy.backupId,
      expectedScopeHash: scopeHash,
      corpusVersion: corpus.version,
      corpusHash: corpus.hash,
      counts,
    }, options.destructive.backups)
    const event = Object.freeze({
      operationId: input.operationId,
      principalId: authorized.principal.id,
      definitionKind: 'block' as const,
      definitionKey: blockKey,
      strategy: strategyStorage(strategy),
      authorizationPolicyVersion: migration.policyVersion,
      corpusVersion: corpus.version,
      corpusHash: corpus.hash,
      previewToken: input.impactToken,
      affectedCounts: counts,
      backup,
    })
    await options.destructive.effects.audit.record(tx, event)
    await options.destructive.effects.outbox.enqueue(tx, event)
    await purgeBlockCorpus(tx, corpus)
  } else if (strategy.kind === 'mapDefinition') {
    if (!replacement) throw new FieldsLifecycleError('validation', 'replacement block is unavailable')
    await applyBlockMap(tx, corpus, blockKey, replacement)
  }

  let result: ResolvedFieldBlock | null
  if (deleting) {
    await tx.execute(sql`DELETE FROM field_block_definitions WHERE key = ${blockKey} AND version = ${current.block.version}`)
    if (strategy.kind === 'purgeWithBackup') await tx.execute(sql`DELETE FROM field_block_definition_versions WHERE block_key = ${blockKey}`)
    result = null
  } else {
    const nextVersion = current.block.version + 1
    let currentRevision = Number(current.row.currentRevision)
    let canonicalHash = current.row.canonicalHash
    let definition = current.block as FieldBlockDefinition
    if (proposed) {
      await assertGroupDependencies(tx, proposed)
      canonicalHash = await fieldsRequestHash(proposed)
      if (canonicalHash !== current.row.canonicalHash) {
        currentRevision += 1
        await tx.execute(sql`INSERT INTO field_block_definition_versions (block_key, revision, canonical_hash, definition, origin, created_at) VALUES (${blockKey}, ${currentRevision}, ${canonicalHash}, ${JSON.stringify(proposed)}, 'db', ${new Date().toISOString()})`)
        definition = proposed
      }
    }
    const active = deactivate ? false : current.block.active
    await tx.execute(sql`UPDATE field_block_definitions SET version = ${nextVersion}, active = ${active}, current_revision = ${currentRevision}, canonical_hash = ${canonicalHash}, definition = ${JSON.stringify(definition)}, updated_at = ${new Date().toISOString()} WHERE key = ${blockKey} AND version = ${current.block.version}`)
    if (proposed?.template) await validateDefinitionTemplate(proposed, await resolveFieldBlocks(tx, { codeBlocks: options.codeBlocks }), context)
    result = Object.freeze({
      ...definition,
      origin: 'db',
      version: nextVersion,
      active,
      ...(current.block.shadowedDbVersion === undefined ? {} : { shadowedDbVersion: current.block.shadowedDbVersion }),
    })
  }
  await writeFieldsReceipt(tx, {
    operationId: input.operationId,
    kind: 'fields:apply-block-change',
    context: authorized,
    requestHash,
    result: result ? Object.freeze({ key: result.key, version: result.version }) : Object.freeze({ deleted: true }),
  })
  return result
}

/** Internal composition seam for definition reconciliation; intentionally not re-exported from package index. */
export const __fieldBlockLifecycleInternals = Object.freeze({
  normalizeDefinition,
  readCurrentRows,
  readCurrentBlock,
  mergeCurrent,
  validateDefinitionGraph,
  assertGroupDependencies,
  blockCorpus,
  blockChangeIncompatibilities,
  applyBlockMap,
  purgeBlockCorpus,
  validateBlockFieldMap,
  readBlockVersion,
  parseNativeBlockBackup,
})
