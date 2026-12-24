import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import type { ContentSchemaValue } from './schema.js'
import { canonicalContentMigrationHash } from './canonical-hash.js'
import type {
  ContentDefinitionAuthorization,
  ContentDefinitionEvent,
  OnDefinitionChange,
} from './definition-lifecycle.js'
import type { Actor } from '@openprim/util/actor'
import { completeContentType, type ContentTypeInput } from './define-type.js'
import { finishedImport, readRows, saveAlong, type ContentSqlReader } from './rows.js'

export type ContentFeature =
  | 'title'
  | 'editor'
  | 'blocks'
  | 'author'
  | 'featuredImage'
  | 'excerpt'
  | 'comments'
  | 'revisions'
  | 'pageAttributes'
  | 'postFormats'
  | 'customFields'
  | 'trackbacks'

export interface ContentTypeLabels {
  name: string
  singularName: string
  menuName: string
  nameAdminBar: string
  addNew: string
  addNewItem: string
  editItem: string
  newItem: string
  viewItem: string
  viewItems: string
  searchItems: string
  notFound: string
  notFoundInTrash: string
  parentItemColon: string
  allItems: string
  archives: string
  attributes: string
  insertIntoItem: string
  uploadedToThisItem: string
  featuredImage: string
  setFeaturedImage: string
  removeFeaturedImage: string
  useFeaturedImage: string
  filterItemsList: string
  filterByDate: string
  itemsListNavigation: string
  itemsList: string
  itemPublished: string
  itemPublishedPrivately: string
  itemRevertedToDraft: string
  itemScheduled: string
  itemUpdated: string
  itemLink: string
  itemLinkDescription: string
}

export interface ContentTypeCapabilities {
  manageType: string
  migrateAll: string
  /** To choose the terms of an entry, besides the right to change it. Terms themselves need `taxonomy.manage`. */
  manageTerms: string
  create: string
  read: string
  readPrivate: string
  readProtected: string
  editOwn: string
  editOthers: string
  editPrivate: string
  editPublished: string
  publish: string
  deleteOwn: string
  deleteOthers: string
  deletePrivate: string
  deletePublished: string
}

export interface ContentTypeRewrite {
  slug: string
  withFront?: boolean
  feeds?: boolean
  pages?: boolean
}

export type ContentTemplateValue =
  | string
  | number
  | boolean
  | null
  | readonly ContentTemplateValue[]
  | { readonly [key: string]: ContentTemplateValue }

export interface ContentTemplateBlock {
  type: string
  attributes?: Readonly<Record<string, ContentTemplateValue>>
  children?: readonly ContentTemplateBlock[]
}

export interface ContentTypeDefinition {
  key: string
  labels: ContentTypeLabels
  description?: string
  public: boolean
  hierarchical: boolean
  excludeFromSearch: boolean
  publiclyQueryable: boolean
  showUi: boolean
  showInMenu: boolean | string
  showInNavMenus: boolean
  showInAdminBar: boolean
  menuPosition?: number
  menuIcon?: string
  capabilities: ContentTypeCapabilities
  supports: readonly ContentFeature[]
  taxonomies: readonly string[]
  hasArchive: boolean | string
  rewrite: false | ContentTypeRewrite
  queryVariable: false | string
  canExport: boolean
  deleteWithAuthor: boolean | null
  rest: false | { base: string; namespace: string; revisions: boolean; autosaves: boolean }
  defaultTemplateKey: string
  template?: readonly ContentTemplateBlock[]
  templateLock?: false | 'insert' | 'all' | 'contentOnly'
  statusKeys?: readonly string[]
  active: boolean
  position?: number
}

export type CodeContentType = ContentTypeDefinition & { readonly origin: 'code' }
export interface ResolvedContentType extends ContentTypeDefinition {
  readonly origin: 'code' | 'db'
  readonly version: number
  readonly revision: number
  readonly canonicalHash: string
  readonly shadowedDbVersion?: number
}
export type ContentTypePatch = Partial<Omit<ContentTypeDefinition, 'key' | 'active'>>

export type ContentDefinitionExecutor = {
  execute<Row extends Record<string, unknown> = Record<string, unknown>>(query: SQLWrapper): Promise<readonly Row[]>
}

export type ContentDefinitionErrorCode =
  | 'invalid-definition'
  | 'definition-conflict'
  | 'definition-not-found'
  | 'stale-definition'
  | 'code-definition-owned'
  | 'operation-conflict'
  | 'invalid-receipt'
  | 'stale-impact'
  | 'backup-required'
  | 'backup-mismatch'
  | 'strategy-conflict'
  | 'authorization-drift'
  | 'unsupported-capability'

const FOR_VISITORS: Partial<Record<ContentDefinitionErrorCode, { code: string; status: number }>> = {
  'invalid-definition': { code: 'CONTENT_TYPE_INVALID', status: 422 },
  'definition-not-found': { code: 'CONTENT_TYPE_NOT_FOUND', status: 404 },
  'definition-conflict': { code: 'CONTENT_TYPE_EXISTS', status: 409 },
  'strategy-conflict': { code: 'CONTENT_TYPE_IN_USE', status: 409 },
  'stale-definition': { code: 'CONTENT_TYPE_CHANGED', status: 409 },
  'stale-impact': { code: 'CONTENT_TYPE_CHANGED', status: 409 },
  'authorization-drift': { code: 'CONTENT_TYPE_CHANGED', status: 409 },
  'operation-conflict': { code: 'CONTENT_OPERATION_REUSED', status: 409 },
}

export class ContentDefinitionError extends Error {
  get publicError() { return FOR_VISITORS[this.code] ?? null }
  override readonly name = 'ContentDefinitionError'

  constructor(
    readonly code: ContentDefinitionErrorCode,
    readonly detail: string,
    readonly field?: string,
  ) {
    super(`content definition ${code}: ${detail}`)
  }
}

export function isContentDefinitionError(error: unknown): error is ContentDefinitionError {
  return error instanceof ContentDefinitionError
}

const TYPE_KEY = /^[a-z][a-z0-9_-]{0,63}$/
const CAPABILITY_KEYS = [
  'manageType', 'migrateAll', 'manageTerms', 'create', 'read', 'readPrivate', 'readProtected',
  'editOwn', 'editOthers', 'editPrivate', 'editPublished', 'publish', 'deleteOwn', 'deleteOthers',
  'deletePrivate', 'deletePublished',
] as const satisfies readonly (keyof ContentTypeCapabilities)[]
const LABEL_KEYS = [
  'name', 'singularName', 'menuName', 'nameAdminBar', 'addNew', 'addNewItem', 'editItem', 'newItem',
  'viewItem', 'viewItems', 'searchItems', 'notFound', 'notFoundInTrash', 'parentItemColon', 'allItems',
  'archives', 'attributes', 'insertIntoItem', 'uploadedToThisItem', 'featuredImage', 'setFeaturedImage',
  'removeFeaturedImage', 'useFeaturedImage', 'filterItemsList', 'filterByDate', 'itemsListNavigation',
  'itemsList', 'itemPublished', 'itemPublishedPrivately', 'itemRevertedToDraft', 'itemScheduled',
  'itemUpdated', 'itemLink', 'itemLinkDescription',
] as const satisfies readonly (keyof ContentTypeLabels)[]
const FEATURE_SET = new Set<ContentFeature>([
  'title', 'editor', 'blocks', 'author', 'featuredImage', 'excerpt', 'comments', 'revisions',
  'pageAttributes', 'postFormats', 'customFields', 'trackbacks',
])

function invalid(detail: string, field?: string): never {
  throw new ContentDefinitionError('invalid-definition', detail, field)
}

function bounded(value: unknown, field: string, max = 256): string {
  if (typeof value !== 'string') invalid('must be a string', field)
  const normalized = value.trim()
  if (normalized.length === 0 || normalized.length > max) invalid(`must contain 1..${max} characters`, field)
  return normalized
}

function finitePosition(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) invalid('must be a safe integer', field)
  return value
}

function uniqueSorted(values: readonly string[], field: string): readonly string[] {
  if (!Array.isArray(values)) invalid('must be an array', field)
  const normalized = values.map((value, index) => bounded(value, `${field}[${index}]`, 128))
  return Object.freeze([...new Set(normalized)].sort())
}

function normalizeTemplateValue(value: ContentTemplateValue, path: string, depth = 0): ContentTemplateValue {
  if (depth > 32) invalid('template nesting exceeds 32 levels', path)
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) invalid('template numbers must be finite', path)
    return value
  }
  if (Array.isArray(value)) return Object.freeze(value.map((item, index) => normalizeTemplateValue(item, `${path}[${index}]`, depth + 1)))
  if (typeof value === 'object') {
    const out: Record<string, ContentTemplateValue> = {}
    for (const key of Object.keys(value).sort()) {
      out[key] = normalizeTemplateValue((value as Record<string, ContentTemplateValue>)[key]!, `${path}.${key}`, depth + 1)
    }
    return Object.freeze(out)
  }
  invalid('unsupported template value', path)
}

function normalizeTemplateBlock(block: ContentTemplateBlock, path: string, depth = 0): ContentTemplateBlock {
  if (depth > 32) invalid('template nesting exceeds 32 levels', path)
  if (!block || typeof block !== 'object' || Array.isArray(block)) invalid('must be an object', path)
  if (block.attributes !== undefined && (!block.attributes || typeof block.attributes !== 'object' || Array.isArray(block.attributes))) {
    invalid('must be an object', `${path}.attributes`)
  }
  if (block.children !== undefined && !Array.isArray(block.children)) invalid('must be an array', `${path}.children`)
  const type = bounded(block.type, `${path}.type`, 128)
  const attributes = block.attributes
    ? Object.freeze(Object.fromEntries(Object.keys(block.attributes).sort().map((key) => [key, normalizeTemplateValue(block.attributes![key]!, `${path}.attributes.${key}`)])))
    : undefined
  const children = block.children
    ? Object.freeze(block.children.map((child, index) => normalizeTemplateBlock(child, `${path}.children[${index}]`, depth + 1)))
    : undefined
  return Object.freeze({ type, ...(attributes ? { attributes } : {}), ...(children ? { children } : {}) })
}

export function normalizeContentTypeDefinition(definition: ContentTypeDefinition): ContentTypeDefinition {
  if (typeof definition?.key !== 'string' || !TYPE_KEY.test(definition.key)) invalid('must be a stable lowercase machine key', 'key')
  const labels = Object.fromEntries(LABEL_KEYS.map((key) => [key, bounded(definition.labels?.[key], `labels.${key}`, 256)])) as unknown as ContentTypeLabels
  const capabilities = Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, bounded(definition.capabilities?.[key], `capabilities.${key}`, 128)])) as unknown as ContentTypeCapabilities
  if (!Array.isArray(definition.supports)) invalid('must be an array', 'supports')
  for (const [index, feature] of definition.supports.entries()) {
    if (!FEATURE_SET.has(feature)) invalid(`unknown feature ${String(feature)}`, `supports[${index}]`)
  }
  const supports = Object.freeze([...new Set(definition.supports)].sort()) as readonly ContentFeature[]
  const taxonomies = uniqueSorted(definition.taxonomies ?? [], 'taxonomies')
  const statusKeys = definition.statusKeys === undefined ? undefined : uniqueSorted(definition.statusKeys, 'statusKeys')
  const defaultTemplateKey = bounded(definition.defaultTemplateKey, 'defaultTemplateKey', 128)

  if (definition.rewrite !== false && (!definition.rewrite || typeof definition.rewrite !== 'object' || Array.isArray(definition.rewrite))) {
    invalid('must be false or an object', 'rewrite')
  }
  if (definition.rest !== false && (!definition.rest || typeof definition.rest !== 'object' || Array.isArray(definition.rest))) {
    invalid('must be false or an object', 'rest')
  }
  if (definition.template !== undefined && !Array.isArray(definition.template)) invalid('must be an array', 'template')
  if (definition.hasArchive !== false && !definition.publiclyQueryable) invalid('archive requires publiclyQueryable', 'hasArchive')
  if (definition.rewrite !== false && !definition.publiclyQueryable) invalid('rewrite requires publiclyQueryable', 'rewrite')
  if (definition.template !== undefined && !supports.includes('blocks')) invalid('template requires blocks support', 'template')
  if (!definition.hierarchical && supports.includes('pageAttributes')) {
    // pageAttributes remains useful for menu order/template; only parent assignment is hierarchy-gated.
  }
  if (definition.rest !== false) {
    if (definition.rest.revisions && !supports.includes('revisions')) invalid('REST revisions require revisions support', 'rest.revisions')
    if (definition.rest.autosaves && (!supports.includes('revisions') || !supports.includes('editor'))) {
      invalid('REST autosaves require revisions and editor support', 'rest.autosaves')
    }
  }

  const rewrite = definition.rewrite === false ? false : Object.freeze({
    slug: bounded(definition.rewrite.slug, 'rewrite.slug', 128),
    ...(definition.rewrite.withFront === undefined ? {} : { withFront: Boolean(definition.rewrite.withFront) }),
    ...(definition.rewrite.feeds === undefined ? {} : { feeds: Boolean(definition.rewrite.feeds) }),
    ...(definition.rewrite.pages === undefined ? {} : { pages: Boolean(definition.rewrite.pages) }),
  })
  const rest = definition.rest === false ? false : Object.freeze({
    base: bounded(definition.rest.base, 'rest.base', 128),
    namespace: bounded(definition.rest.namespace, 'rest.namespace', 128),
    revisions: Boolean(definition.rest.revisions),
    autosaves: Boolean(definition.rest.autosaves),
  })
  const template = definition.template === undefined
    ? undefined
    : Object.freeze(definition.template.map((block, index) => normalizeTemplateBlock(block, `template[${index}]`)))

  return Object.freeze({
    key: definition.key,
    labels: Object.freeze(labels),
    ...(definition.description === undefined ? {} : { description: bounded(definition.description, 'description', 4096) }),
    public: Boolean(definition.public),
    hierarchical: Boolean(definition.hierarchical),
    excludeFromSearch: Boolean(definition.excludeFromSearch),
    publiclyQueryable: Boolean(definition.publiclyQueryable),
    showUi: Boolean(definition.showUi),
    showInMenu: typeof definition.showInMenu === 'string' ? bounded(definition.showInMenu, 'showInMenu', 128) : Boolean(definition.showInMenu),
    showInNavMenus: Boolean(definition.showInNavMenus),
    showInAdminBar: Boolean(definition.showInAdminBar),
    ...(finitePosition(definition.menuPosition, 'menuPosition') === undefined ? {} : { menuPosition: definition.menuPosition }),
    ...(definition.menuIcon === undefined ? {} : { menuIcon: bounded(definition.menuIcon, 'menuIcon', 256) }),
    capabilities: Object.freeze(capabilities),
    supports,
    taxonomies,
    hasArchive: typeof definition.hasArchive === 'string' ? bounded(definition.hasArchive, 'hasArchive', 128) : Boolean(definition.hasArchive),
    rewrite,
    queryVariable: typeof definition.queryVariable === 'string' ? bounded(definition.queryVariable, 'queryVariable', 128) : false,
    canExport: Boolean(definition.canExport),
    deleteWithAuthor: definition.deleteWithAuthor === null ? null : Boolean(definition.deleteWithAuthor),
    rest,
    defaultTemplateKey,
    ...(template ? { template } : {}),
    ...(definition.templateLock === undefined ? {} : { templateLock: definition.templateLock }),
    ...(statusKeys ? { statusKeys } : {}),
    active: Boolean(definition.active),
    ...(finitePosition(definition.position, 'position') === undefined ? {} : { position: definition.position }),
  })
}

/** Takes a full definition, or a short one: `defineContentType({ key: 'article', name: 'Article', plural: 'Articles', public: true })`. */
export function defineContentType(definition: ContentTypeDefinition | ContentTypeInput): CodeContentType {
  return Object.freeze({ ...normalizeContentTypeDefinition(completeContentType(definition)), origin: 'code' as const })
}

function parseDefinition(value: unknown): ContentTypeDefinition {
  const parsed = typeof value === 'string' ? JSON.parse(value) as unknown : value
  return normalizeContentTypeDefinition(parsed as ContentTypeDefinition)
}

function bool(value: unknown): boolean {
  return value === true || value === 1 || value === '1'
}

interface DefinitionRow extends Record<string, unknown> {
  key: string
  origin: string
  version: number | string
  currentRevision: number | string
  canonicalHash: string
  definition: unknown
  active: boolean | number | string
  shadowedDbVersion: number | string | null
}

async function definitionRows(db: ContentSqlReader, kind: 'type' | 'status', key?: string, onlyFinished = false): Promise<readonly DefinitionRow[]> {
  const table = kind === 'type' ? 'content_type_definitions' : 'content_status_definitions'
  const where = sql` WHERE ${key === undefined ? sql`true` : sql`key = ${key}`}${onlyFinished ? sql` AND ${finishedImport(table)}` : sql.empty()}`
  return readRows<DefinitionRow>(db, sql`SELECT key, origin, version, current_revision AS "currentRevision", canonical_hash AS "canonicalHash", definition, active, shadowed_db_version AS "shadowedDbVersion" FROM ${sql.raw(table)}${where}`)
}

export async function resolveContentTypes(
  db: ContentSqlReader,
  opts: { codeTypes?: readonly CodeContentType[] } = {},
): Promise<ResolvedContentType[]> {
  return resolveTypeRows(await definitionRows(db, 'type', undefined, true), opts)
}

async function resolveTypeRows(
  rows: readonly DefinitionRow[],
  opts: { codeTypes?: readonly CodeContentType[] },
): Promise<ResolvedContentType[]> {
  const code = new Map((opts.codeTypes ?? []).map((definition) => [definition.key, defineContentType(definition)]))
  const dbRows = new Map(rows.map((row) => [row.key, row]))
  const resolved: ResolvedContentType[] = []

  for (const definition of code.values()) {
    const collision = dbRows.get(definition.key)
    const canonicalHash = await canonicalContentMigrationHash(definition)
    resolved.push(Object.freeze({
      ...definition,
      version: collision?.origin === 'code' ? Number(collision.version) : 1,
      revision: collision?.origin === 'code' ? Number(collision.currentRevision) : 1,
      canonicalHash,
      ...(collision && collision.origin !== 'code' ? { shadowedDbVersion: Number(collision.version) } : {}),
    }))
  }

  for (const row of rows) {
    if (code.has(row.key)) continue
    const definition = parseDefinition(row.definition)
    resolved.push(Object.freeze({
      ...definition,
      active: bool(row.active),
      origin: row.origin === 'code' ? 'code' : 'db',
      version: Number(row.version),
      revision: Number(row.currentRevision),
      canonicalHash: row.canonicalHash,
      ...(row.shadowedDbVersion === null ? {} : { shadowedDbVersion: Number(row.shadowedDbVersion) }),
    }))
  }

  return resolved.sort((left, right) =>
    (left.position ?? 0) - (right.position ?? 0)
      || left.labels.name.localeCompare(right.labels.name)
      || left.key.localeCompare(right.key))
}

export async function resolveContentType(
  db: ContentSqlReader,
  key: string,
  opts: { codeTypes?: readonly CodeContentType[] } = {},
): Promise<ResolvedContentType> {
  const [type] = await resolveTypeRows(await definitionRows(db, 'type', key, true), {
    codeTypes: opts.codeTypes?.filter(definition => definition.key === key),
  })
  if (!type || type.key !== key) throw new ContentDefinitionError('definition-not-found', 'content type is not registered')
  return type
}

export interface DefinitionReceiptPayload {
  requestHash: string
  principalScope: string
  result: ContentSchemaValue
}

export function principalScope(actor: Actor): string {
  return `${actor.tenantId ?? ''}:${actor.userId}`
}

export async function readDefinitionReceipt(db: ContentDefinitionExecutor, operationId: string, expectedKind?: string): Promise<DefinitionReceiptPayload | undefined> {
  const rows = await readRows<{ payload: unknown; kind?: string; state?: string }>(db, sql`SELECT payload${expectedKind ? sql`, kind, state` : sql.empty()}
    FROM content_lifecycle_journal WHERE operation_id = ${operationId}`)
  const receipt = rows[0]
  if (!receipt || receipt.payload === undefined) return undefined
  if (expectedKind && (receipt.kind !== expectedKind || receipt.state !== 'committed')) {
    throw new ContentDefinitionError('operation-conflict', 'operation id was already used for a different definition action')
  }
  return parseDefinitionReceipt(receipt.payload)
}

function parseDefinitionReceipt(raw: unknown): DefinitionReceiptPayload {
  const payload = typeof raw === 'string' ? JSON.parse(raw) as DefinitionReceiptPayload : raw as DefinitionReceiptPayload
  if (!payload || typeof payload.requestHash !== 'string' || typeof payload.principalScope !== 'string') {
    throw new ContentDefinitionError('invalid-receipt', 'operation receipt is malformed')
  }
  return payload
}

export async function writeDefinitionReceipt(
  db: ContentDefinitionExecutor,
  input: { operationId: string; kind: string; payload: DefinitionReceiptPayload },
): Promise<void> {
  await db.execute(definitionReceiptInsert(input))
}

export function definitionReceiptInsert(
  input: { operationId: string; kind: string; payload: DefinitionReceiptPayload },
): SQL {
  const now = new Date().toISOString()
  return sql`INSERT INTO content_lifecycle_journal (id, operation_id, kind, state, payload, created_at, updated_at)
    VALUES (${crypto.randomUUID()}, ${input.operationId}, ${input.kind}, 'committed', ${JSON.stringify(input.payload)}, ${now}, ${now})`
}

export function definitionVersionInsert(
  input: { kind: 'type' | 'status'; key: string; revision: number; canonicalHash: string; definition: ContentSchemaValue; origin: 'code' | 'db' | 'import' },
): SQL {
  const now = new Date().toISOString()
  return sql`INSERT INTO content_definition_versions (definition_kind, definition_key, revision, canonical_hash, definition, origin, created_at)
    VALUES (${input.kind}, ${input.key}, ${input.revision}, ${input.canonicalHash}, ${JSON.stringify(input.definition)}, ${input.origin}, ${now})`
}

export type ContentDefinitionCreation<T> = {
  result: T
  mutation?: { statements: readonly SQL[]; event: ContentDefinitionEvent }
}

export async function planCreateContentDefinition<T extends { key: string }, R>(
  db: ContentDefinitionExecutor,
  actor: Actor,
  input: { definition: T; operationId: string; kind: 'type' | 'status'; code?: readonly { key: string }[] },
  authorization: ContentDefinitionAuthorization,
  resolveResult: (definition: T, canonicalHash: string) => R,
): Promise<ContentDefinitionCreation<R>> {
  const { definition, operationId, kind } = input
  const { key } = definition
  if (typeof operationId !== 'string' || !operationId.trim() || operationId.length > 256) {
    throw new ContentDefinitionError('invalid-definition', 'operation id must be a bounded string', 'operationId')
  }
  const { policyVersion } = await authorization.assert(db, actor, kind === 'type' ? 'createType' : 'createStatus', key)
  if (input.code?.some(candidate => candidate.key === key)) {
    throw new ContentDefinitionError('definition-conflict', 'database definition cannot shadow a code-owned key', 'key')
  }

  const requestHash = await canonicalContentMigrationHash({ definition, operationId })
  const scope = principalScope(actor)
  const journalKind = `definition:create:${kind}`
  const [journal] = await db.execute<{ kind: string; state: string; payload: unknown }>(sql`SELECT kind, state, payload FROM content_lifecycle_journal WHERE operation_id = ${operationId}`)
  if (journal) {
    if (journal.kind !== journalKind || journal.state !== 'committed') {
      throw new ContentDefinitionError('operation-conflict', 'operation id was already used for a different operation')
    }
    const replay = parseDefinitionReceipt(journal.payload)
    if (replay.requestHash !== requestHash || replay.principalScope !== scope) {
      throw new ContentDefinitionError('operation-conflict', 'operation id was already used for different bytes or scope')
    }
    return { result: Object.freeze(replay.result as R) }
  }

  const table = kind === 'type' ? sql`content_type_definitions` : sql`content_status_definitions`
  const takenKey = sql`SELECT 1 FROM ${table} WHERE key = ${key}
    UNION ALL SELECT 1 FROM content_definition_versions WHERE definition_kind = ${kind} AND definition_key = ${key}
    LIMIT 1`
  if ((await db.execute(takenKey)).length !== 0) {
    throw new ContentDefinitionError('definition-conflict', 'content definition key already exists', 'key')
  }

  const canonicalHash = await canonicalContentMigrationHash(definition)
  const now = new Date().toISOString()
  const result = Object.freeze(resolveResult(definition, canonicalHash))
  const event: ContentDefinitionEvent = {
    id: crypto.randomUUID(), version: 1, kind: 'dbDefinitionCreated', operationId, userId: actor.userId,
    definitionKind: kind, definitionKey: key, definitionHash: canonicalHash, revision: 1, authorizationPolicyVersion: policyVersion,
  }
  return {
    result,
    mutation: {
      statements: [
        sql`INSERT INTO ${table} (key, origin, version, active, current_revision, canonical_hash, definition, created_at, updated_at)
          VALUES (${key}, 'db', 1, ${true}, 1, ${canonicalHash}, ${JSON.stringify(definition)}, ${now}, ${now})`,
        definitionVersionInsert({ kind, key, revision: 1, canonicalHash, definition: definition as unknown as ContentSchemaValue, origin: 'db' }),
        definitionReceiptInsert({ operationId, kind: journalKind, payload: { requestHash, principalScope: scope, result: result as ContentSchemaValue } }),
      ],
      event,
    },
  }
}

export async function executeContentDefinitionCreation<T>(
  db: ContentDefinitionExecutor,
  plan: ContentDefinitionCreation<T>,
  onChange: OnDefinitionChange | undefined,
): Promise<T> {
  if (plan.mutation) {
    for (const statement of plan.mutation.statements) await db.execute(statement)
    await saveAlong(db, onChange?.(plan.mutation.event))
  }
  return plan.result
}

export function planCreateContentType(
  db: ContentDefinitionExecutor,
  actor: Actor,
  input: { definition: ContentTypeDefinition; operationId: string },
  authorization: ContentDefinitionAuthorization,
  opts: { codeTypes?: readonly CodeContentType[] },
): Promise<ContentDefinitionCreation<ResolvedContentType>> {
  const definition = normalizeContentTypeDefinition({ ...input.definition, active: true })
  return planCreateContentDefinition(db, actor, { ...input, kind: 'type', definition, code: opts.codeTypes }, authorization,
    (normalized, canonicalHash) => ({ ...normalized, origin: 'db', version: 1, revision: 1, canonicalHash }))
}

export async function createContentType(
  db: ContentDefinitionExecutor,
  actor: Actor,
  input: { definition: ContentTypeDefinition; operationId: string },
  authorization: ContentDefinitionAuthorization,
  onChange: OnDefinitionChange | undefined,
  opts: { codeTypes?: readonly CodeContentType[] } = {},
): Promise<ResolvedContentType> {
  return executeContentDefinitionCreation(db, await planCreateContentType(db, actor, input, authorization, opts), onChange)
}

export const __contentRegistryInternals = /* @__PURE__ */ Object.freeze({
  definitionRows,
  parseDefinition,
  bool,
})
