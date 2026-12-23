import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import { d1AssertPreviousChanges, type D1BatchItem, type D1Client, type D1PreparedContribution } from '@openprim/db/sqlite/d1'
import { authorizeContentAction, ContentAuthorizationError, type ContentPrincipal } from './authz.js'
import {
  ContentHierarchyError,
  d1ContentDefinitionGuard,
  preparePermanentContentDelete,
  readD1PermanentDeleteEvidence,
  validateContentParent,
  type ContentPermanentDeletePlan,
  type D1DefinitionPin,
} from './hierarchy.js'
import { canonicalContentMigrationHash } from './migrations/content-model.js'
import type {
  ContentEntry,
  ContentMediaRef,
  ContentPasswordAdapter,
  ContentRevision,
  ContentTemplateRegistry,
  ContentUpdatePatch,
  ContentVisibility,
  ContentWriteInput,
  ProtectedContentRead,
  Sanitize,
  TermRef,
} from './model.js'
import { ContentDefinitionError, resolveContentType, resolveContentTypes, type ResolvedContentType } from './registry.js'
import { assertActiveContentTransaction, type ContentSchemaValue, type ContentTransaction } from './schema.js'
import { resolveContentStatus, resolveContentStatuses, type ResolvedContentStatus } from './status.js'

export type ContentLifecycleErrorCode =
  | 'validation'
  | 'access-denied'
  | 'not-found'
  | 'conflict'
  | 'capability-unavailable'
  | 'stale-version'
  | 'operation-conflict'
  | 'integrity'

export class ContentLifecycleError extends Error {
  override readonly name = 'ContentLifecycleError'
  constructor(readonly code: ContentLifecycleErrorCode, readonly detail: string, readonly field?: string) {
    super(`content lifecycle ${code}: ${detail}${field ? ` (${field})` : ''}`)
  }
}

export interface ContentAuthorAuthority {
  assertAssign(principal: ContentPrincipal, targetAuthorId: string): Promise<void> | void
  assertTransfer(principal: ContentPrincipal, fromAuthorId: string, targetAuthorId: string): Promise<void> | void
}

export interface ContentMutationContext {
  operationId: string
  principal: ContentPrincipal
  type: ResolvedContentType
  before: Readonly<ContentEntry | null>
  proposed: Readonly<ContentEntry | null>
}
export interface ContentHooks {
  beforeValidate?(ctx: ContentMutationContext): Promise<void> | void
  afterValidate?(ctx: ContentMutationContext): Promise<void> | void
  beforeCommit?(ctx: ContentMutationContext): Promise<void> | void
}
export interface ContentOutbox {
  enqueue(tx: ContentTransaction, event: {
    id: string
    version: 1
    operationId: string
    kind: 'written' | 'transitioned' | 'deleted' | 'reparented'
    entryId: string
    occurredAt: Date
  }): Promise<void>
}
export interface ContentCapabilityAdapters {
  validateMediaRef?(ref: ContentMediaRef, principal: ContentPrincipal): Promise<void>
}
export interface ContentWriteDependencies {
  sanitize: Sanitize
  /** The templates that an entry can choose. Leave it out when you have none. */
  templates?: ContentTemplateRegistry
  authors?: ContentAuthorAuthority
  capabilities?: ContentCapabilityAdapters
  hooks?: ContentHooks
  outbox?: ContentOutbox
}
export interface ContentTransitionRule {
  from: string | '*'
  to: string
  capability: keyof ResolvedContentType['capabilities']
  requiresScheduleAt?: boolean
}
export interface ContentTransitionDependencies {
  types: readonly ResolvedContentType[]
  statuses: readonly ResolvedContentStatus[]
  rules: readonly ContentTransitionRule[]
  hooks?: ContentHooks
  outbox?: ContentOutbox
}
export interface ContentPermanentDeleteDependencies {
  hooks?: ContentHooks
  outbox?: ContentOutbox
}

export interface ContentD1PermanentDeleteDependencies {
  hooks?: ContentHooks
  prepareEffects(
    db: Pick<D1Client, 'prepare'>,
    events: readonly Parameters<ContentOutbox['enqueue']>[1][],
  ): readonly D1BatchItem[] | Promise<readonly D1BatchItem[]>
}
export interface ContentPermanentDeleteResult { id: string; parentDeletionRevisionId: string }
export interface ContentAutosave {
  id: string
  entryId: string
  parentRevisionId: string
  snapshot: ContentUpdatePatch
  createdAt: Date
  createdBy: string
}

interface ContentLifecycleReader {
  execute<Row extends Record<string, unknown> = Record<string, unknown>>(query: SQLWrapper): Promise<readonly Row[]>
}

interface EntryRow extends Record<string, unknown> {
  id: string
  slug: string
  type: string
  title: string
  body: string
  status: string
  visibility: ContentVisibility
  publishedAt: string | Date | null
  author: string
  createdAt: string | Date
  updatedAt: string | Date
  parentId: string | null
  menuOrder: number | string
  templateKey: string | null
  excerpt: string
  featuredMedia: unknown
  commentStatus: 'open' | 'closed'
  pingStatus: 'open' | 'closed'
  sticky: boolean | number | string
  format: string | null
  deletedAt: string | Date | null
  lastEditedBy: string
  typeDefinitionRevision: number | string
  statusDefinitionRevision: number | string
  passwordProtected: boolean | number | string
}
interface ReceiptRow extends Record<string, unknown> { payload: unknown }
interface LifecycleReceipt {
  requestHash: string
  principalScope: string
  result: ContentSchemaValue
}

function principalScope(principal: ContentPrincipal): string {
  return `${principal.tenantId ?? ''}:${principal.id}`
}
function bool(value: boolean | number | string): boolean {
  return value === true || value === 1 || value === '1' || value === 'true'
}
function asDate(value: string | Date, field: string): Date {
  const parsed = value instanceof Date ? new Date(value.getTime()) : new Date(value)
  if (Number.isNaN(parsed.getTime())) throw new ContentLifecycleError('integrity', 'stored timestamp is invalid', field)
  return parsed
}
function parseJson(value: unknown): ContentSchemaValue | null {
  if (value === null) return null
  if (typeof value === 'string') {
    try { return JSON.parse(value) as ContentSchemaValue } catch { return value }
  }
  return value as ContentSchemaValue
}
function plainObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ContentLifecycleError('integrity', 'stored object is malformed')
  return value as Record<string, unknown>
}
function nonEmptyString(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string') throw new ContentLifecycleError('validation', 'must be a string', field)
  const normalized = value.trim()
  if (!normalized || normalized.length > max) throw new ContentLifecycleError('validation', `must contain 1..${max} characters`, field)
  return normalized
}
function nullableString(value: unknown, field: string, max: number): string | null {
  if (value === null) return null
  return nonEmptyString(value, field, max)
}
function exactDate(value: Date, field: string): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) throw new ContentLifecycleError('validation', 'must be a valid Date', field)
  return new Date(value.getTime())
}
function uniqueStrings(value: unknown, field: string, max = 10_000): string[] {
  if (!Array.isArray(value) || value.length > max) throw new ContentLifecycleError('validation', `must be an array with at most ${max} items`, field)
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const string = nonEmptyString(item, field, 256)
    if (!seen.has(string)) { seen.add(string); out.push(string) }
  }
  return out
}
function entryBase(row: EntryRow, terms: readonly TermRef[]): ContentEntry {
  const media = parseJson(row.featuredMedia)
  return Object.freeze({
    id: row.id,
    slug: row.slug,
    type: row.type,
    title: row.title,
    body: row.body,
    status: row.status,
    visibility: row.visibility,
    publishedAt: row.publishedAt === null ? null : asDate(row.publishedAt, 'publishedAt'),
    author: row.author,
    terms: Object.freeze([...terms]) as TermRef[],
    createdAt: asDate(row.createdAt, 'createdAt'),
    updatedAt: asDate(row.updatedAt, 'updatedAt'),
    parentId: row.parentId,
    menuOrder: Number(row.menuOrder),
    templateKey: row.templateKey,
    excerpt: row.excerpt,
    featuredMedia: media === null ? null : plainObject(media) as unknown as ContentMediaRef,
    commentStatus: row.commentStatus,
    pingStatus: row.pingStatus,
    passwordProtected: bool(row.passwordProtected),
    sticky: bool(row.sticky),
    format: row.format,
    deletedAt: row.deletedAt === null ? null : asDate(row.deletedAt, 'deletedAt'),
    lastEditedBy: row.lastEditedBy,
    typeDefinitionRevision: Number(row.typeDefinitionRevision),
    statusDefinitionRevision: Number(row.statusDefinitionRevision),
  })
}

const ENTRY_SELECT = sql.raw(`id, slug, type, title, body, status, visibility,
  published_at AS "publishedAt", author, created_at AS "createdAt", updated_at AS "updatedAt",
  parent_id AS "parentId", menu_order AS "menuOrder", template_key AS "templateKey", excerpt,
  featured_media AS "featuredMedia", comment_status AS "commentStatus", ping_status AS "pingStatus",
  sticky, format, deleted_at AS "deletedAt", last_edited_by AS "lastEditedBy",
  type_definition_revision AS "typeDefinitionRevision", status_definition_revision AS "statusDefinitionRevision",
  EXISTS (SELECT 1 FROM content_password_credentials c WHERE c.entry_id = content_entries.id) AS "passwordProtected"`)

async function termsForEntry(tx: ContentLifecycleReader, entryId: string): Promise<TermRef[]> {
  const rows = await tx.execute<{ id: string; taxonomy: string; slug: string; name: string; parentId: string | null; depth: number | string }>(sql`
    SELECT t.id, t.taxonomy, t.slug, t.name, t.parent_id AS "parentId", t.depth
    FROM content_entry_terms et INNER JOIN content_terms t ON t.id = et.term_id
    WHERE et.entry_id = ${entryId} ORDER BY t.depth, t.name, t.id`)
  return rows.map((row) => Object.freeze({ id: row.id, taxonomy: row.taxonomy, slug: row.slug, name: row.name, parentId: row.parentId, depth: Number(row.depth) }))
}
async function readEntry(tx: ContentLifecycleReader, id: string): Promise<ContentEntry | undefined> {
  const rows = await tx.execute<EntryRow>(sql`SELECT ${ENTRY_SELECT} FROM content_entries WHERE id = ${id}`)
  if (!rows[0]) return undefined
  return entryBase(rows[0], await termsForEntry(tx, id))
}
async function requireEntry(tx: ContentLifecycleReader, id: string): Promise<ContentEntry> {
  const entry = await readEntry(tx, id)
  if (!entry) throw new ContentLifecycleError('access-denied', 'content is unavailable')
  return entry
}

function schemaValue(value: unknown): ContentSchemaValue {
  return JSON.parse(JSON.stringify(value)) as ContentSchemaValue
}
async function requestHash(value: unknown): Promise<string> {
  return canonicalContentMigrationHash(schemaValue(value))
}
async function readReceipt(tx: ContentTransaction, operationId: string): Promise<LifecycleReceipt | undefined> {
  const rows = await tx.execute<ReceiptRow>(sql`SELECT payload FROM content_lifecycle_journal WHERE operation_id = ${operationId}`)
  if (!rows[0]) return undefined
  const raw = typeof rows[0].payload === 'string' ? JSON.parse(rows[0].payload) : rows[0].payload
  const receipt = raw as Partial<LifecycleReceipt>
  if (!receipt || typeof receipt.requestHash !== 'string' || typeof receipt.principalScope !== 'string' || receipt.result === undefined) {
    throw new ContentLifecycleError('integrity', 'operation receipt is malformed')
  }
  return receipt as LifecycleReceipt
}
async function writeReceipt(tx: ContentTransaction, input: { operationId: string; kind: string; entryId?: string; requestHash: string; principal: ContentPrincipal; result: unknown }): Promise<void> {
  const now = new Date().toISOString()
  const payload: LifecycleReceipt = { requestHash: input.requestHash, principalScope: principalScope(input.principal), result: schemaValue(input.result) }
  await tx.execute(sql`INSERT INTO content_lifecycle_journal (id, operation_id, kind, entry_id, state, payload, created_at, updated_at)
    VALUES (${crypto.randomUUID()}, ${input.operationId}, ${input.kind}, ${input.entryId ?? null}, 'committed', ${JSON.stringify(payload)}, ${now}, ${now})`)
}
async function replayEntry(tx: ContentTransaction, receipt: LifecycleReceipt, expectedHash: string, principal: ContentPrincipal): Promise<ContentEntry | undefined> {
  if (receipt.requestHash !== expectedHash || receipt.principalScope !== principalScope(principal)) throw new ContentLifecycleError('operation-conflict', 'operation id was already used for different input or principal')
  const result = plainObject(receipt.result)
  if (typeof result.id !== 'string') return undefined
  return readEntry(tx, result.id)
}
async function eventId(operationId: string, kind: string, entryId: string): Promise<string> {
  return canonicalContentMigrationHash({ operationId, kind, entryId })
}
async function enqueue(tx: ContentTransaction, outbox: ContentOutbox | undefined, operationId: string, kind: 'written'|'transitioned'|'deleted'|'reparented', entryId: string, occurredAt: Date): Promise<void> {
  if (!outbox) return
  await outbox.enqueue(tx, { id: await eventId(operationId, kind, entryId), version: 1, operationId, kind, entryId, occurredAt })
}
function mutationContext(operationId: string, principal: ContentPrincipal, type: ResolvedContentType, before: ContentEntry | null, proposed: ContentEntry | null): ContentMutationContext {
  return Object.freeze({ operationId, principal, type, before: before ? Object.freeze(before) : null, proposed: proposed ? Object.freeze(proposed) : null })
}
async function runValidateHooks(hooks: ContentHooks | undefined, ctx: ContentMutationContext): Promise<void> {
  await hooks?.beforeValidate?.(ctx)
  await hooks?.afterValidate?.(ctx)
}
async function runBeforeCommit(hooks: ContentHooks | undefined, ctx: ContentMutationContext): Promise<void> {
  await hooks?.beforeCommit?.(ctx)
}
function assertFeature(type: ResolvedContentType, feature: ResolvedContentType['supports'][number], field: string): void {
  if (!type.supports.includes(feature)) throw new ContentLifecycleError('validation', `${field} is not supported by content type ${type.key}`, field)
}
function assertTypeActive(type: ResolvedContentType): void {
  if (!type.active) throw new ContentLifecycleError('validation', 'content type is inactive', 'type')
}
function assertVisibility(value: unknown): ContentVisibility {
  if (value !== 'public' && value !== 'private' && value !== 'members') throw new ContentLifecycleError('validation', 'must be public, private, or members', 'visibility')
  return value
}
function assertMediaRef(value: unknown): ContentMediaRef | null {
  if (value === null) return null
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ContentLifecycleError('validation', 'must be an opaque media reference', 'featuredMedia')
  const ref = value as Record<string, unknown>
  const id = nonEmptyString(ref.id, 'featuredMedia.id', 256)
  const keys = Object.keys(ref)
  if (keys.some((key) => key !== 'id' && key !== 'kind')) throw new ContentLifecycleError('validation', 'contains unsupported media reference keys', 'featuredMedia')
  const kind = ref.kind === undefined ? undefined : nonEmptyString(ref.kind, 'featuredMedia.kind', 128)
  return Object.freeze({ id, ...(kind ? { kind } : {}) })
}
function assertAvailableTerms(type: ResolvedContentType, termIds: readonly string[], rows: readonly Pick<TermRef, 'id' | 'taxonomy'>[]): void {
  if (rows.length !== termIds.length) throw new ContentLifecycleError('validation', 'one or more terms are unavailable', 'termIds')
  const found = new Set(rows.map((row) => row.id))
  if (termIds.some((id) => !found.has(id))) throw new ContentLifecycleError('validation', 'one or more terms are unavailable', 'termIds')
  for (const row of rows) if (!type.taxonomies.includes(row.taxonomy)) throw new ContentLifecycleError('validation', `taxonomy ${row.taxonomy} is not assigned to content type ${type.key}`, 'termIds')
}
async function validateTerms(tx: ContentLifecycleReader, type: ResolvedContentType, termIds: readonly string[]): Promise<void> {
  if (termIds.length === 0) return
  const rows = await tx.execute<{ id: string; taxonomy: string }>(sql`SELECT id, taxonomy FROM content_terms WHERE id IN (${sql.join(termIds.map((id) => sql`${id}`), sql`, `)})`)
  assertAvailableTerms(type, termIds, rows)
}
async function replaceTerms(tx: ContentTransaction, entryId: string, termIds: readonly string[]): Promise<void> {
  await tx.execute(sql`DELETE FROM content_entry_terms WHERE entry_id = ${entryId}`)
  for (const termId of termIds) await tx.execute(sql`INSERT INTO content_entry_terms (entry_id, term_id) VALUES (${entryId}, ${termId})`)
}
function initialStatus(type: ResolvedContentType, registry: readonly ResolvedContentStatus[]): ResolvedContentStatus {
  const statuses = registry.filter((status) => status.active && (type.statusKeys === undefined || type.statusKeys.includes(status.key)))
  const found = statuses.find((status) => status.key === 'draft') ?? statuses.find((status) => !status.published && !status.internal) ?? statuses[0]
  if (!found) throw new ContentLifecycleError('integrity', 'content type has no active status')
  return found
}
async function resolveExactTypeStatus(tx: ContentLifecycleReader, entry: ContentEntry): Promise<{ type: ResolvedContentType; status: ResolvedContentStatus }> {
  try {
    const [type, status] = await Promise.all([resolveContentType(tx, entry.type), resolveContentStatus(tx, entry.status)])
    if (entry.typeDefinitionRevision !== type.revision || entry.statusDefinitionRevision !== status.revision) {
      throw new ContentLifecycleError('integrity', 'entry references stale definition revisions')
    }
    return { type, status }
  } catch (error) {
    if (error instanceof ContentLifecycleError) throw error
    throw new ContentLifecycleError('integrity', 'entry definition metadata is unavailable')
  }
}
function sanitizeHtml(sanitize: Sanitize, value: unknown, field: string): string {
  if (typeof sanitize !== 'function') throw new ContentLifecycleError('capability-unavailable', 'HTML sanitizer is required', field)
  if (typeof value !== 'string') throw new ContentLifecycleError('validation', 'must be a string', field)
  const safe = sanitize(value)
  if (typeof safe !== 'string') throw new ContentLifecycleError('integrity', 'sanitizer must return a string', field)
  return safe
}
function validateTemplate(type: ResolvedContentType, key: string | null | undefined, templates: ContentTemplateRegistry | undefined): string | null | undefined {
  if (key === undefined) return undefined
  assertFeature(type, 'pageAttributes', 'templateKey')
  if (key === null) return null
  const normalized = nonEmptyString(key, 'templateKey', 256)
  const descriptor = templates?.resolve(type.key, normalized)
  if (!descriptor || !descriptor.typeKeys.includes(type.key)) throw new ContentLifecycleError('validation', 'template is unavailable for this content type', 'templateKey')
  return normalized
}
async function validateParent(tx: ContentLifecycleReader, type: ResolvedContentType, entryId: string | undefined, parentId: string | null | undefined): Promise<string | null | undefined> {
  if (parentId === undefined) return undefined
  if (parentId !== null) nonEmptyString(parentId, 'parentId', 256)
  if (!type.hierarchical && parentId !== null) throw new ContentLifecycleError('validation', 'flat content types cannot have parents', 'parentId')
  await validateContentParent(tx, { ...(entryId ? { entryId } : {}), type, parentId })
  return parentId
}
function normalizeMenuOrder(type: ResolvedContentType, value: unknown): number | undefined {
  if (value === undefined) return undefined
  assertFeature(type, 'pageAttributes', 'menuOrder')
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < -2_147_483_648 || value > 2_147_483_647) throw new ContentLifecycleError('validation', 'must be a 32-bit integer', 'menuOrder')
  return value
}
function normalizeCommentStatus(type: ResolvedContentType, value: unknown): 'open'|'closed'|undefined {
  if (value === undefined) return undefined
  assertFeature(type, 'comments', 'commentStatus')
  if (value !== 'open' && value !== 'closed') throw new ContentLifecycleError('validation', 'must be open or closed', 'commentStatus')
  return value
}
function normalizePingStatus(type: ResolvedContentType, value: unknown): 'open'|'closed'|undefined {
  if (value === undefined) return undefined
  assertFeature(type, 'trackbacks', 'pingStatus')
  if (value !== 'open' && value !== 'closed') throw new ContentLifecycleError('validation', 'must be open or closed', 'pingStatus')
  return value
}

function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error
  while (current) {
    const code = (current as { code?: unknown }).code
    const message = current instanceof Error ? current.message : String(current)
    if (code === '23505' || /content_entries_type_slug_uq|duplicate key|unique constraint/i.test(message)) return true
    current = current instanceof Error ? (current as Error & { cause?: unknown }).cause : undefined
  }
  return false
}
async function termRefsByIds(tx: ContentTransaction, termIds: readonly string[]): Promise<TermRef[]> {
  if (termIds.length === 0) return []
  const rows = await tx.execute<{ id: string; taxonomy: string; slug: string; name: string; parentId: string | null; depth: number | string }>(sql`
    SELECT id, taxonomy, slug, name, parent_id AS "parentId", depth FROM content_terms
    WHERE id IN (${sql.join(termIds.map((id) => sql`${id}`), sql`, `)}) ORDER BY depth, name, id`)
  return rows.map((row) => Object.freeze({ id: row.id, taxonomy: row.taxonomy, slug: row.slug, name: row.name, parentId: row.parentId, depth: Number(row.depth) }))
}
function revisionSnapshot(entry: ContentEntry): ContentSchemaValue {
  return schemaValue({
    id: entry.id, slug: entry.slug, type: entry.type, title: entry.title, body: entry.body,
    status: entry.status, visibility: entry.visibility, publishedAt: entry.publishedAt?.toISOString() ?? null,
    author: entry.author, termIds: entry.terms.map((term) => term.id), parentId: entry.parentId,
    menuOrder: entry.menuOrder, templateKey: entry.templateKey, excerpt: entry.excerpt,
    featuredMedia: entry.featuredMedia, commentStatus: entry.commentStatus, pingStatus: entry.pingStatus,
    passwordProtected: entry.passwordProtected, sticky: entry.sticky, format: entry.format,
    deletedAt: entry.deletedAt?.toISOString() ?? null, lastEditedBy: entry.lastEditedBy,
    typeDefinitionRevision: entry.typeDefinitionRevision, statusDefinitionRevision: entry.statusDefinitionRevision,
    createdAt: entry.createdAt.toISOString(), updatedAt: entry.updatedAt.toISOString(),
  })
}
async function snapshotRevision(tx: ContentTransaction, entry: ContentEntry, editor: string): Promise<string> {
  const id = crypto.randomUUID()
  await tx.execute(sql`INSERT INTO content_revisions
    (id, entry_id, title, body, slug, type, term_ids, snapshot, editor, created_at)
    VALUES (${id}, ${entry.id}, ${entry.title}, ${entry.body}, ${entry.slug}, ${entry.type},
      ${JSON.stringify(entry.terms.map((term) => term.id))}, ${JSON.stringify(revisionSnapshot(entry))}, ${editor}, ${new Date().toISOString()})`)
  return id
}

export interface ContentD1RevisionContributionResult {
  readonly revisionId: string
  readonly entryId: string
  readonly expectedUpdatedAt: string
}

export interface ContentD1RevisionInput {
  /** Caller-held authorized snapshot from the preceding content read. */
  readonly entry: ContentEntry
  readonly type: ResolvedContentType
  readonly status: ResolvedContentStatus
}

/**
 * Prepare a parent content revision for one host-owned D1 batch. This function
 * performs authorization against caller-held evidence before preflight reads;
 * no mutation is executed here.
 */
export async function prepareContentRevisionD1(
  db: Pick<D1Client, 'execute' | 'prepare'>,
  input: ContentD1RevisionInput,
  principal: ContentPrincipal,
): Promise<D1PreparedContribution<ContentD1RevisionContributionResult>> {
  const expected = input.entry
  const entryId = nonEmptyString(expected.id, 'entry.id', 256)
  const expectedUpdatedAt = exactDate(expected.updatedAt, 'entry.updatedAt')
  if (input.type.key !== expected.type || input.type.revision !== expected.typeDefinitionRevision
    || input.status.key !== expected.status || input.status.revision !== expected.statusDefinitionRevision) {
    throw new ContentLifecycleError('integrity', 'caller-held entry definition pins are inconsistent')
  }
  authorizeContentAction({ principal, type: input.type, status: input.status, operation: 'edit', entry: expected })
  if (!input.type.supports.includes('revisions')) throw new ContentLifecycleError('capability-unavailable', 'revisions are disabled for this content type')

  const before = await requireEntry(db, entryId)
  const { type, status } = await resolveExactTypeStatus(db, before)
  if (JSON.stringify(revisionSnapshot(before)) !== JSON.stringify(revisionSnapshot(expected))
    || type.revision !== input.type.revision || type.canonicalHash !== input.type.canonicalHash
    || status.revision !== input.status.revision || status.canonicalHash !== input.status.canonicalHash) {
    throw new ContentLifecycleError('stale-version', 'content changed after caller read it')
  }

  const revisionId = crypto.randomUUID()
  const createdAt = new Date().toISOString()
  const expectedIso = expectedUpdatedAt.toISOString()
  const expectedTermIds = Object.freeze([...expected.terms.map((term) => term.id)].sort())
  const termSetGuard = expectedTermIds.length === 0
    ? sql`NOT EXISTS (SELECT 1 FROM content_entry_terms WHERE entry_id=${entryId})`
    : sql`NOT EXISTS (
        SELECT term_id FROM content_entry_terms WHERE entry_id=${entryId}
        EXCEPT SELECT column1 FROM (VALUES ${sql.join(expectedTermIds.map((termId) => sql`(${termId})`), sql`,`)})
      ) AND NOT EXISTS (
        SELECT column1 FROM (VALUES ${sql.join(expectedTermIds.map((termId) => sql`(${termId})`), sql`,`)})
        EXCEPT SELECT term_id FROM content_entry_terms WHERE entry_id=${entryId}
      )`
  const guard = db.prepare(sql`SELECT CASE WHEN
    EXISTS (SELECT 1 FROM content_entries WHERE id=${entryId} AND updated_at=${expectedIso}
      AND type=${before.type} AND status=${before.status}
      AND type_definition_revision=${before.typeDefinitionRevision}
      AND status_definition_revision=${before.statusDefinitionRevision})
    AND EXISTS (SELECT 1 FROM content_type_definitions WHERE key=${before.type} AND active=true
      AND current_revision=${type.revision} AND canonical_hash=${type.canonicalHash})
    AND EXISTS (SELECT 1 FROM content_status_definitions WHERE key=${before.status} AND active=true
      AND current_revision=${status.revision} AND canonical_hash=${status.canonicalHash})
    AND ${termSetGuard}
    THEN 1 ELSE json_extract('not-json', '$') END AS ok`)
  const insert = db.prepare(sql`INSERT INTO content_revisions
    (id, entry_id, title, body, slug, type, term_ids, snapshot, editor, created_at)
    VALUES (${revisionId}, ${before.id}, ${before.title}, ${before.body}, ${before.slug}, ${before.type},
      ${JSON.stringify(expectedTermIds)}, ${JSON.stringify(revisionSnapshot(before))}, ${principal.id}, ${createdAt})`)
  return Object.freeze({
    items: Object.freeze([guard, insert]) as readonly [typeof guard, typeof insert],
    result: Object.freeze({ revisionId, entryId, expectedUpdatedAt: expectedIso }),
  })
}

interface NormalizedWrite {
  slug: string
  title: string
  body: string
  excerpt?: string
  visibility?: ContentVisibility
  author?: string
  termIds?: string[]
  parentId?: string | null
  menuOrder?: number
  templateKey?: string | null
  featuredMedia?: ContentMediaRef | null
  commentStatus?: 'open'|'closed'
  pingStatus?: 'open'|'closed'
  sticky?: boolean
  format?: string | null
}

type ContentWriteValidation = {
  terms(type: ResolvedContentType, termIds: readonly string[]): Promise<void>
  parent(type: ResolvedContentType, entryId: string | undefined, parentId: string | null | undefined): Promise<string | null | undefined>
}

async function normalizeWrite(
  tx: ContentLifecycleReader,
  type: ResolvedContentType,
  raw: ContentWriteInput | ContentUpdatePatch,
  deps: Omit<ContentWriteDependencies, 'outbox'>,
  principal: ContentPrincipal,
  mode: 'create'|'update',
  entryId?: string,
  validation?: ContentWriteValidation,
): Promise<NormalizedWrite> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new ContentLifecycleError('validation', 'input must be an object')
  const candidate = raw as Record<string, unknown>
  const allowed = new Set(['slug','type','title','body','excerpt','visibility','author','termIds','parentId','menuOrder','templateKey','featuredMedia','commentStatus','pingStatus','sticky','format'])
  for (const key of Object.keys(candidate)) if (!allowed.has(key)) throw new ContentLifecycleError('validation', 'field is owned by another lifecycle operation', key)
  if (mode === 'update' && Object.prototype.hasOwnProperty.call(candidate, 'type')) throw new ContentLifecycleError('validation', 'content type reassignment requires definition migration machinery', 'type')
  if (mode === 'update' && Object.keys(candidate).length === 0) throw new ContentLifecycleError('validation', 'empty update patches are not allowed')

  const out: Partial<NormalizedWrite> = {}
  if (mode === 'create' || Object.prototype.hasOwnProperty.call(candidate, 'slug')) out.slug = nonEmptyString(candidate.slug, 'slug', 200)
  if (mode === 'create' || Object.prototype.hasOwnProperty.call(candidate, 'title')) {
    if (type.supports.includes('title')) out.title = nonEmptyString(candidate.title, 'title', 300)
    else {
      if (candidate.title !== '') throw new ContentLifecycleError('validation', 'title is not supported by this content type', 'title')
      out.title = ''
    }
  }
  if (mode === 'create' || Object.prototype.hasOwnProperty.call(candidate, 'body')) {
    if (type.supports.includes('editor') || type.supports.includes('blocks')) out.body = sanitizeHtml(deps.sanitize, candidate.body, 'body')
    else {
      if (candidate.body !== '') throw new ContentLifecycleError('validation', 'body is not supported by this content type', 'body')
      out.body = ''
    }
  }
  if (Object.prototype.hasOwnProperty.call(candidate, 'excerpt')) {
    assertFeature(type, 'excerpt', 'excerpt')
    if (typeof candidate.excerpt !== 'string' || candidate.excerpt.length > 100_000) throw new ContentLifecycleError('validation', 'must be a string up to 100000 characters', 'excerpt')
    out.excerpt = candidate.excerpt
  }
  if (Object.prototype.hasOwnProperty.call(candidate, 'visibility')) out.visibility = assertVisibility(candidate.visibility)
  if (Object.prototype.hasOwnProperty.call(candidate, 'author')) {
    assertFeature(type, 'author', 'author')
    const target = nonEmptyString(candidate.author, 'author', 256)
    if (!deps.authors) throw new ContentLifecycleError('capability-unavailable', 'author authority adapter is required', 'author')
    await deps.authors.assertAssign(principal, target)
    out.author = target
  }
  if (Object.prototype.hasOwnProperty.call(candidate, 'termIds')) {
    const termIds = uniqueStrings(candidate.termIds, 'termIds')
    authorizeContentAction({ principal, type, operation: 'manageTerms' })
    if (validation) await validation.terms(type, termIds)
    else await validateTerms(tx, type, termIds)
    out.termIds = termIds
  }
  if (Object.prototype.hasOwnProperty.call(candidate, 'parentId')) {
    const parentId = candidate.parentId as string | null
    out.parentId = validation ? await validation.parent(type, entryId, parentId) : await validateParent(tx, type, entryId, parentId)
  }
  if (Object.prototype.hasOwnProperty.call(candidate, 'menuOrder')) out.menuOrder = normalizeMenuOrder(type, candidate.menuOrder)
  if (Object.prototype.hasOwnProperty.call(candidate, 'templateKey')) out.templateKey = validateTemplate(type, candidate.templateKey as string|null, deps.templates)
  if (Object.prototype.hasOwnProperty.call(candidate, 'featuredMedia')) {
    assertFeature(type, 'featuredImage', 'featuredMedia')
    const ref = assertMediaRef(candidate.featuredMedia)
    if (ref !== null) {
      if (!deps.capabilities?.validateMediaRef) throw new ContentLifecycleError('capability-unavailable', 'media validation adapter is required', 'featuredMedia')
      await deps.capabilities.validateMediaRef(ref, principal)
    }
    out.featuredMedia = ref
  }
  if (Object.prototype.hasOwnProperty.call(candidate, 'commentStatus')) out.commentStatus = normalizeCommentStatus(type, candidate.commentStatus)
  if (Object.prototype.hasOwnProperty.call(candidate, 'pingStatus')) out.pingStatus = normalizePingStatus(type, candidate.pingStatus)
  if (Object.prototype.hasOwnProperty.call(candidate, 'sticky')) {
    if (typeof candidate.sticky !== 'boolean') throw new ContentLifecycleError('validation', 'must be a boolean', 'sticky')
    out.sticky = candidate.sticky
  }
  if (Object.prototype.hasOwnProperty.call(candidate, 'format')) {
    assertFeature(type, 'postFormats', 'format')
    out.format = nullableString(candidate.format, 'format', 128)
  }
  return out as NormalizedWrite
}

async function authorizeAuthorTransfer(
  before: ContentEntry,
  normalized: NormalizedWrite,
  principal: ContentPrincipal,
  authors: ContentAuthorAuthority | undefined,
): Promise<void> {
  if (normalized.author === undefined || normalized.author === before.author) return
  if (!authors) throw new ContentLifecycleError('capability-unavailable', 'author authority adapter is required', 'author')
  await authors.assertTransfer(principal, before.author, normalized.author)
}

function proposedContentUpdate(
  before: ContentEntry,
  normalized: NormalizedWrite,
  terms: TermRef[],
  now: Date,
  principal: ContentPrincipal,
): ContentEntry {
  return Object.freeze({
    ...before,
    ...(normalized.slug === undefined ? {} : { slug: normalized.slug }),
    ...(normalized.title === undefined ? {} : { title: normalized.title }),
    ...(normalized.body === undefined ? {} : { body: normalized.body }),
    ...(normalized.excerpt === undefined ? {} : { excerpt: normalized.excerpt }),
    ...(normalized.visibility === undefined ? {} : { visibility: normalized.visibility }),
    ...(normalized.author === undefined ? {} : { author: normalized.author }),
    terms,
    ...(normalized.parentId === undefined ? {} : { parentId: normalized.parentId }),
    ...(normalized.menuOrder === undefined ? {} : { menuOrder: normalized.menuOrder }),
    ...(normalized.templateKey === undefined ? {} : { templateKey: normalized.templateKey }),
    ...(normalized.featuredMedia === undefined ? {} : { featuredMedia: normalized.featuredMedia }),
    ...(normalized.commentStatus === undefined ? {} : { commentStatus: normalized.commentStatus }),
    ...(normalized.pingStatus === undefined ? {} : { pingStatus: normalized.pingStatus }),
    ...(normalized.sticky === undefined ? {} : { sticky: normalized.sticky }),
    ...(normalized.format === undefined ? {} : { format: normalized.format }),
    updatedAt: now,
    lastEditedBy: principal.id,
  })
}

function updateContentSql(proposed: ContentEntry, expectedUpdatedAt: Date): SQL {
  return sql`UPDATE content_entries SET
    slug = ${proposed.slug}, title = ${proposed.title}, body = ${proposed.body}, visibility = ${proposed.visibility},
    author = ${proposed.author}, parent_id = ${proposed.parentId}, menu_order = ${proposed.menuOrder}, template_key = ${proposed.templateKey},
    excerpt = ${proposed.excerpt}, featured_media = ${proposed.featuredMedia === null ? null : JSON.stringify(proposed.featuredMedia)},
    comment_status = ${proposed.commentStatus}, ping_status = ${proposed.pingStatus}, sticky = ${proposed.sticky}, format = ${proposed.format},
    last_edited_by = ${proposed.lastEditedBy}, updated_at = ${proposed.updatedAt.toISOString()}
    WHERE id = ${proposed.id} AND updated_at = ${expectedUpdatedAt.toISOString()} RETURNING id`
}

export type ContentCreateEntryInput = ContentWriteInput & { operationId: string }

async function normalizeContentCreate(
  db: ContentLifecycleReader,
  input: ContentCreateEntryInput,
  principal: ContentPrincipal,
  deps: Omit<ContentWriteDependencies, 'outbox'>,
  validation?: ContentWriteValidation,
) {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new ContentLifecycleError('validation', 'input must be an object')
  }
  const operationId = nonEmptyString(input.operationId, 'operationId', 256)
  const typeKey = nonEmptyString(input.type, 'type', 128)
  let type: ResolvedContentType
  try {
    type = await resolveContentType(db, typeKey)
    assertTypeActive(type)
    authorizeContentAction({ principal, type, operation: 'create' })
  } catch {
    throw new ContentLifecycleError('access-denied', 'content type is unavailable')
  }
  const { operationId: _operationId, ...writeInput } = input
  let normalized: NormalizedWrite
  try {
    normalized = await normalizeWrite(db, type, writeInput, deps, principal, 'create', undefined, validation)
  } catch (error) {
    if (error instanceof ContentHierarchyError && error.code === 'invalid-parent') throw unavailableCreateParent()
    throw error
  }
  const hash = await requestHash({ typeKey, input: normalized })
  return { operationId, type, normalized, hash }
}

interface CreateParent extends Record<string, unknown> {
  id: string
  type: string
  status: string
  visibility: ContentVisibility
  author: string
  updatedAt: string | Date
  deletedAt: string | Date | null
  typeDefinitionRevision: number | string
  statusDefinitionRevision: number | string
}

function createParentQuery(parentId: string): SQL {
  return sql`SELECT id, type, status, visibility, author, updated_at AS "updatedAt", deleted_at AS "deletedAt",
    type_definition_revision AS "typeDefinitionRevision", status_definition_revision AS "statusDefinitionRevision"
    FROM content_entries WHERE id = ${parentId}`
}

function unavailableCreateParent(): ContentHierarchyError {
  return new ContentHierarchyError('invalid-parent', 'parent is unavailable or belongs to another active hierarchy')
}

function authorizeCreateParent(
  parent: CreateParent | undefined,
  type: ResolvedContentType,
  statuses: readonly ResolvedContentStatus[],
  principal: ContentPrincipal,
): asserts parent is CreateParent {
  const status = statuses.find((candidate) => candidate.key === parent?.status)
  if (!parent || parent.type !== type.key || parent.deletedAt !== null || parent.status === 'trashed'
    || Number(parent.typeDefinitionRevision) !== type.revision || !status?.active
    || Number(parent.statusDefinitionRevision) !== status.revision
    || (parent.visibility === 'members' && !principal.member)) throw unavailableCreateParent()
  try {
    authorizeContentAction({ principal, type, status, operation: 'read', entry: parent })
  } catch {
    throw unavailableCreateParent()
  }
}

function authorizeCreateReplay(
  entry: ContentEntry | undefined,
  type: ResolvedContentType,
  statuses: readonly ResolvedContentStatus[],
  principal: ContentPrincipal,
): asserts entry is ContentEntry {
  const status = statuses.find((candidate) => candidate.key === entry?.status)
  if (!entry || entry.type !== type.key || entry.typeDefinitionRevision !== type.revision
    || entry.deletedAt !== null || entry.status === 'trashed' || !status?.active
    || entry.statusDefinitionRevision !== status.revision || (entry.visibility === 'members' && !principal.member)) {
    throw new ContentLifecycleError('access-denied', 'content is unavailable')
  }
  // Only the person who made the entry gets here. As long as nobody has changed it, it holds just what they sent.
  const unchanged = entry.updatedAt.getTime() === entry.createdAt.getTime()
  const readable = unchanged ? { ...status, published: true, internal: false } : status
  try {
    authorizeContentAction({ principal, type, status: readable, entry, operation: entry.passwordProtected ? 'readProtected' : 'read' })
  } catch {
    throw new ContentLifecycleError('access-denied', 'content is unavailable')
  }
}

function proposedContentCreate(
  type: ResolvedContentType,
  status: ResolvedContentStatus,
  normalized: NormalizedWrite,
  termRefs: TermRef[],
  principal: ContentPrincipal,
): ContentEntry {
  const now = new Date()
  return Object.freeze({
    id: crypto.randomUUID(), slug: normalized.slug, type: type.key, title: normalized.title, body: normalized.body,
    status: status.key, visibility: normalized.visibility ?? 'public', publishedAt: null,
    author: normalized.author ?? principal.id, terms: Object.freeze([...termRefs]) as TermRef[], createdAt: now, updatedAt: now,
    parentId: normalized.parentId ?? null, menuOrder: normalized.menuOrder ?? 0,
    templateKey: normalized.templateKey ?? null, excerpt: normalized.excerpt ?? '',
    featuredMedia: normalized.featuredMedia ?? null, commentStatus: normalized.commentStatus ?? 'open',
    pingStatus: normalized.pingStatus ?? 'open', passwordProtected: false, sticky: normalized.sticky ?? false,
    format: normalized.format ?? null, deletedAt: null, lastEditedBy: principal.id,
    typeDefinitionRevision: type.revision, statusDefinitionRevision: status.revision,
  })
}

function insertContentSql(proposed: ContentEntry): SQL {
  return sql`INSERT INTO content_entries
    (id, slug, type, title, body, status, visibility, published_at, author, created_at, updated_at,
     parent_id, menu_order, template_key, excerpt, featured_media, comment_status, ping_status, sticky,
     format, deleted_at, last_edited_by, type_definition_revision, status_definition_revision)
    VALUES (${proposed.id}, ${proposed.slug}, ${proposed.type}, ${proposed.title}, ${proposed.body}, ${proposed.status},
     ${proposed.visibility}, NULL, ${proposed.author}, ${proposed.createdAt.toISOString()}, ${proposed.updatedAt.toISOString()},
     ${proposed.parentId}, ${proposed.menuOrder}, ${proposed.templateKey}, ${proposed.excerpt},
     ${proposed.featuredMedia === null ? null : JSON.stringify(proposed.featuredMedia)},
     ${proposed.commentStatus}, ${proposed.pingStatus}, ${proposed.sticky}, ${proposed.format}, NULL,
     ${proposed.lastEditedBy}, ${proposed.typeDefinitionRevision}, ${proposed.statusDefinitionRevision})`
}

export async function createContentEntry(
  tx: ContentTransaction,
  input: ContentCreateEntryInput,
  principal: ContentPrincipal,
  deps: ContentWriteDependencies,
): Promise<ContentEntry> {
  assertActiveContentTransaction(tx)
  const { operationId, type, normalized, hash } = await normalizeContentCreate(tx, input, principal, deps)
  const statuses = await resolveContentStatuses(tx)
  if (normalized.parentId) {
    const [parent] = await tx.execute<CreateParent>(sql`${createParentQuery(normalized.parentId)} FOR SHARE`)
    authorizeCreateParent(parent, type, statuses, principal)
  }
  const replay = await readReceipt(tx, operationId)
  if (replay) {
    const entry = await replayEntry(tx, replay, hash, principal)
    authorizeCreateReplay(entry, type, statuses, principal)
    return entry
  }
  const status = initialStatus(type, statuses)
  const termIds = normalized.termIds ?? []
  const termRefs = await termRefsByIds(tx, termIds)
  const proposed = proposedContentCreate(type, status, normalized, termRefs, principal)
  const ctx = mutationContext(operationId, principal, type, null, proposed)
  await runValidateHooks(deps.hooks, ctx)
  await runBeforeCommit(deps.hooks, ctx)
  try {
    await tx.execute(insertContentSql(proposed))
  } catch (error) {
    if (isUniqueViolation(error)) throw new ContentLifecycleError('conflict', 'slug already exists for this content type', 'slug')
    throw error
  }
  await replaceTerms(tx, proposed.id, termIds)
  await writeReceipt(tx, { operationId, kind: 'content:create', entryId: proposed.id, requestHash: hash, principal, result: { id: proposed.id } })
  await enqueue(tx, deps.outbox, operationId, 'written', proposed.id, proposed.createdAt)
  return (await readEntry(tx, proposed.id))!
}

export async function updateContentEntry(
  tx: ContentTransaction,
  id: string,
  input: { patch: ContentUpdatePatch; expectedUpdatedAt: Date; operationId: string },
  principal: ContentPrincipal,
  deps: ContentWriteDependencies,
): Promise<ContentEntry> {
  assertActiveContentTransaction(tx)
  const operationId = nonEmptyString(input.operationId, 'operationId', 256)
  const expectedUpdatedAt = exactDate(input.expectedUpdatedAt, 'expectedUpdatedAt')
  const before = await requireEntry(tx, id)
  const { type, status } = await resolveExactTypeStatus(tx, before)
  authorizeContentAction({ principal, type, status, operation: 'edit', entry: before })
  const normalized = await normalizeWrite(tx, type, input.patch, deps, principal, 'update', id)
  await authorizeAuthorTransfer(before, normalized, principal, deps.authors)
  const hash = await requestHash({ id, expectedUpdatedAt: expectedUpdatedAt.toISOString(), patch: normalized })
  const replay = await readReceipt(tx, operationId)
  if (replay) {
    const entry = await replayEntry(tx, replay, hash, principal)
    if (!entry) throw new ContentLifecycleError('operation-conflict', 'recorded update result is no longer available')
    return entry
  }
  if (before.updatedAt.getTime() !== expectedUpdatedAt.getTime()) throw new ContentLifecycleError('stale-version', 'content changed after caller read it')

  const now = nextContentVersion(before)
  const termIds = normalized.termIds ?? before.terms.map((term) => term.id)
  const terms = normalized.termIds === undefined ? before.terms : await termRefsByIds(tx, termIds)
  const proposed = proposedContentUpdate(before, normalized, terms, now, principal)
  const ctx = mutationContext(operationId, principal, type, before, proposed)
  await runValidateHooks(deps.hooks, ctx)
  await runBeforeCommit(deps.hooks, ctx)
  if (type.supports.includes('revisions')) await snapshotRevision(tx, before, principal.id)
  try {
    const updated = await tx.execute<{ id: string }>(updateContentSql(proposed, expectedUpdatedAt))
    if (updated.length !== 1) throw new ContentLifecycleError('stale-version', 'content changed during update')
  } catch (error) {
    if (isUniqueViolation(error)) throw new ContentLifecycleError('conflict', 'slug already exists for this content type', 'slug')
    throw error
  }
  if (normalized.termIds !== undefined) await replaceTerms(tx, id, termIds)
  await writeReceipt(tx, { operationId, kind: 'content:update', entryId: id, requestHash: hash, principal, result: { id } })
  await enqueue(tx, deps.outbox, operationId, 'written', id, now)
  return (await readEntry(tx, id))!
}

function resolvedFrom<T extends { key: string }>(values: readonly T[], key: string, field: string): T {
  const found = values.find((item) => item.key === key)
  if (!found) throw new ContentLifecycleError('validation', `${field} is unavailable`, field)
  return found
}
function checkMappedCapability(principal: ContentPrincipal, type: ResolvedContentType, key: keyof ResolvedContentType['capabilities']): void {
  const capability = type.capabilities[key]
  if (!principal.capabilities.has(capability)) throw new ContentLifecycleError('access-denied', 'content is unavailable')
}
function transitionRule(rules: readonly ContentTransitionRule[], from: string, to: string): ContentTransitionRule {
  const rule = rules.find((candidate) => candidate.to === to && (candidate.from === from || candidate.from === '*'))
  if (!rule) throw new ContentLifecycleError('validation', 'status transition is not allowed', 'to')
  return rule
}

export interface ContentEntryTransitionInput {
  readonly to: string
  readonly scheduleAt?: Date
  readonly publishedAt?: Date
}

function transitionDecision(
  before: ContentEntry,
  type: ResolvedContentType,
  currentStatus: ResolvedContentStatus,
  input: ContentEntryTransitionInput,
  principal: ContentPrincipal,
  statuses: readonly ResolvedContentStatus[],
  rules: readonly ContentTransitionRule[],
  now: Date,
) {
  authorizeContentAction({ principal, type, status: currentStatus, operation: 'edit', entry: before })
  const target = resolvedFrom(statuses, input.to, 'to')
  if (!target.active || (type.statusKeys !== undefined && !type.statusKeys.includes(target.key))) throw new ContentLifecycleError('validation', 'target status is not active for this content type', 'to')
  const rule = transitionRule(rules, before.status, target.key)
  checkMappedCapability(principal, type, rule.capability)
  if (target.published) authorizeContentAction({ principal, type, status: currentStatus, operation: 'publish', entry: before })

  const scheduleAt = input.scheduleAt === undefined ? undefined : exactDate(input.scheduleAt, 'scheduleAt')
  const publishedAtInput = input.publishedAt === undefined ? undefined : exactDate(input.publishedAt, 'publishedAt')
  if (scheduleAt && publishedAtInput) throw new ContentLifecycleError('validation', 'scheduleAt and publishedAt are mutually exclusive')
  let publicationDate: Date | null = null
  if (target.transitionInput === 'scheduleAt') {
    if (!scheduleAt || scheduleAt.getTime() <= now.getTime()) throw new ContentLifecycleError('validation', 'scheduled transition requires a future scheduleAt', 'scheduleAt')
    publicationDate = scheduleAt
  } else if (scheduleAt) throw new ContentLifecycleError('validation', 'scheduleAt is not accepted by the target status', 'scheduleAt')
  if (target.transitionInput === 'publishedAt') {
    publicationDate = publishedAtInput ?? now
  } else if (publishedAtInput) throw new ContentLifecycleError('validation', 'publishedAt is not accepted by the target status', 'publishedAt')
  if (rule.requiresScheduleAt && !scheduleAt) throw new ContentLifecycleError('validation', 'transition requires scheduleAt', 'scheduleAt')
  if (before.status === target.key && !(target.published && publishedAtInput)) throw new ContentLifecycleError('validation', 'same-status transition is not a lifecycle change', 'to')
  return { target, scheduleAt, publishedAtInput, publicationDate }
}

function statusLifecycleSql(proposed: ContentEntry, expected: Date): SQL {
  return sql`UPDATE content_entries SET status = ${proposed.status}, status_definition_revision = ${proposed.statusDefinitionRevision},
    published_at = ${proposed.publishedAt?.toISOString() ?? null}, updated_at = ${proposed.updatedAt.toISOString()},
    last_edited_by = ${proposed.lastEditedBy} WHERE id = ${proposed.id} AND updated_at = ${expected.toISOString()} RETURNING id`
}

export async function transitionContent(
  tx: ContentTransaction,
  id: string,
  input: ContentEntryTransitionInput & { expectedUpdatedAt: Date; operationId: string },
  principal: ContentPrincipal,
  deps: ContentTransitionDependencies,
): Promise<ContentEntry> {
  assertActiveContentTransaction(tx)
  const operationId = nonEmptyString(input.operationId, 'operationId', 256)
  const to = nonEmptyString(input.to, 'to', 128)
  const expectedUpdatedAt = exactDate(input.expectedUpdatedAt, 'expectedUpdatedAt')
  const before = await requireEntry(tx, id)
  const type = resolvedFrom(deps.types, before.type, 'type')
  const currentStatus = resolvedFrom(deps.statuses, before.status, 'status')
  if (before.typeDefinitionRevision !== type.revision || before.statusDefinitionRevision !== currentStatus.revision) throw new ContentLifecycleError('integrity', 'entry definition revisions do not match supplied registries')
  const now = nextContentVersion(before)
  const { target, scheduleAt, publishedAtInput, publicationDate } = transitionDecision(
    before, type, currentStatus, { ...input, to }, principal, deps.statuses, deps.rules, new Date(),
  )

  const hash = await requestHash({ id, to, scheduleAt: scheduleAt?.toISOString(), publishedAt: publishedAtInput?.toISOString(), expectedUpdatedAt: expectedUpdatedAt.toISOString() })
  const replay = await readReceipt(tx, operationId)
  if (replay) {
    const entry = await replayEntry(tx, replay, hash, principal)
    if (!entry) throw new ContentLifecycleError('operation-conflict', 'recorded transition result is no longer available')
    return entry
  }
  if (before.updatedAt.getTime() !== expectedUpdatedAt.getTime()) throw new ContentLifecycleError('stale-version', 'content changed after caller read it')
  const proposed: ContentEntry = Object.freeze({ ...before, status: target.key, statusDefinitionRevision: target.revision, publishedAt: publicationDate, updatedAt: now, lastEditedBy: principal.id })
  const ctx = mutationContext(operationId, principal, type, before, proposed)
  await runValidateHooks(deps.hooks, ctx)
  await runBeforeCommit(deps.hooks, ctx)
  if (type.supports.includes('revisions')) await snapshotRevision(tx, before, principal.id)
  const rows = await tx.execute<{ id: string }>(statusLifecycleSql(proposed, expectedUpdatedAt))
  if (rows.length !== 1) throw new ContentLifecycleError('stale-version', 'content changed during transition')
  await writeReceipt(tx, { operationId, kind: 'content:transition', entryId: id, requestHash: hash, principal, result: { id } })
  await enqueue(tx, deps.outbox, operationId, 'transitioned', id, now)
  return (await readEntry(tx, id))!
}

function simpleLifecycleTarget(
  before: ContentEntry,
  type: ResolvedContentType,
  currentStatus: ResolvedContentStatus,
  targetKey: string,
  authorizationOperation: 'edit' | 'delete',
  principal: ContentPrincipal,
  statuses: readonly ResolvedContentStatus[],
): ResolvedContentStatus {
  authorizeContentAction({ principal, type, status: currentStatus, operation: authorizationOperation, entry: before })
  const target = resolvedFrom(statuses, targetKey, 'status')
  if (!target.active || (type.statusKeys !== undefined && !type.statusKeys.includes(target.key))) {
    throw new ContentLifecycleError('validation', 'lifecycle status is not active for this type')
  }
  return target
}

async function simpleLifecycleStatus(
  tx: ContentTransaction,
  id: string,
  input: { expectedUpdatedAt: Date; operationId: string },
  principal: ContentPrincipal,
  deps: Omit<ContentTransitionDependencies, 'rules'>,
  targetKey: string,
  authorizationOperation: 'edit' | 'delete',
): Promise<ContentEntry> {
  assertActiveContentTransaction(tx)
  const before = await requireEntry(tx, id)
  const type = resolvedFrom(deps.types, before.type, 'type')
  const currentStatus = resolvedFrom(deps.statuses, before.status, 'status')
  if (before.typeDefinitionRevision !== type.revision || before.statusDefinitionRevision !== currentStatus.revision) throw new ContentLifecycleError('integrity', 'entry definition revisions do not match supplied registries')
  const target = simpleLifecycleTarget(before, type, currentStatus, targetKey, authorizationOperation, principal, deps.statuses)
  const operationId = nonEmptyString(input.operationId, 'operationId', 256)
  const expected = exactDate(input.expectedUpdatedAt, 'expectedUpdatedAt')
  const hash = await requestHash({ id, targetKey, expectedUpdatedAt: expected.toISOString() })
  const replay = await readReceipt(tx, operationId)
  if (replay) {
    const entry = await replayEntry(tx, replay, hash, principal)
    if (!entry) throw new ContentLifecycleError('operation-conflict', 'recorded lifecycle result is unavailable')
    return entry
  }
  if (before.updatedAt.getTime() !== expected.getTime()) throw new ContentLifecycleError('stale-version', 'content changed after caller read it')
  const now = nextContentVersion(before)
  const proposed: ContentEntry = Object.freeze({ ...before, status: target.key, statusDefinitionRevision: target.revision, publishedAt: null, updatedAt: now, lastEditedBy: principal.id })
  const ctx = mutationContext(operationId, principal, type, before, proposed)
  await runValidateHooks(deps.hooks, ctx)
  await runBeforeCommit(deps.hooks, ctx)
  if (type.supports.includes('revisions')) await snapshotRevision(tx, before, principal.id)
  const rows = await tx.execute<{ id: string }>(statusLifecycleSql(proposed, expected))
  if (rows.length !== 1) throw new ContentLifecycleError('stale-version', 'content changed during lifecycle mutation')
  await writeReceipt(tx, { operationId, kind: `content:${targetKey}`, entryId: id, requestHash: hash, principal, result: { id } })
  await enqueue(tx, deps.outbox, operationId, 'transitioned', id, now)
  return (await readEntry(tx, id))!
}
export function trashContent(tx: ContentTransaction, id: string, input: { expectedUpdatedAt: Date; operationId: string }, principal: ContentPrincipal, deps: Omit<ContentTransitionDependencies,'rules'>): Promise<ContentEntry> {
  return simpleLifecycleStatus(tx, id, input, principal, deps, 'trashed', 'delete')
}
export function restoreContent(tx: ContentTransaction, id: string, input: { expectedUpdatedAt: Date; operationId: string }, principal: ContentPrincipal, deps: Omit<ContentTransitionDependencies,'rules'>): Promise<ContentEntry> {
  return simpleLifecycleStatus(tx, id, input, principal, deps, 'draft', 'edit')
}

function assertEditorialDateAuthority(
  before: ContentEntry,
  type: ResolvedContentType,
  status: ResolvedContentStatus,
  principal: ContentPrincipal,
): void {
  authorizeContentAction({ principal, type, status, operation: 'edit', entry: before })
  if (!((status.dateLabel === 'published' && status.transitionInput === 'publishedAt')
    || (status.dateLabel === 'scheduled' && status.transitionInput === 'scheduleAt'))) {
    throw new ContentLifecycleError('validation', 'this status has no editable editorial date', 'date')
  }
  authorizeContentAction({ principal, type, status, operation: 'publish', entry: before })
}

function assertEditorialDateTime(status: ResolvedContentStatus, date: Date, now: Date): void {
  if (status.transitionInput === 'scheduleAt' && date.getTime() <= now.getTime()) {
    throw new ContentLifecycleError('validation', 'scheduled date must be in the future', 'date')
  }
}

function nextContentVersion(before: ContentEntry): Date {
  return new Date(Math.max(Date.now(), before.updatedAt.getTime() + 1))
}

function editorialDateSql(proposed: ContentEntry, expected: Date): SQL {
  return sql`UPDATE content_entries SET published_at = ${proposed.publishedAt?.toISOString() ?? null},
    updated_at = ${proposed.updatedAt.toISOString()}, last_edited_by = ${proposed.lastEditedBy}
    WHERE id = ${proposed.id} AND updated_at = ${expected.toISOString()} RETURNING id`
}

/** Set the declared editorial date lane while preserving the current status and system dates. */
export async function setContentDate(
  tx: ContentTransaction,
  id: string,
  input: { readonly date: Date; readonly expectedUpdatedAt: Date; readonly operationId: string },
  principal: ContentPrincipal,
  deps: { readonly hooks?: ContentHooks; readonly outbox?: ContentOutbox },
): Promise<ContentEntry> {
  assertActiveContentTransaction(tx)
  const operationId = nonEmptyString(input.operationId, 'operationId', 256)
  const expected = exactDate(input.expectedUpdatedAt, 'expectedUpdatedAt')
  const date = exactDate(input.date, 'date')
  const before = await requireEntry(tx, id)
  const { type, status } = await resolveExactTypeStatus(tx, before)
  assertEditorialDateAuthority(before, type, status, principal)
  const hash = await requestHash({ id, date, expected })
  const replay = await readReceipt(tx, operationId)
  if (replay) {
    const entry = await replayEntry(tx, replay, hash, principal)
    if (!entry) throw new ContentLifecycleError('operation-conflict', 'recorded date change is unavailable')
    return entry
  }
  if (before.updatedAt.getTime() !== expected.getTime()) {
    throw new ContentLifecycleError('stale-version', 'content changed after caller read it')
  }
  assertEditorialDateTime(status, date, new Date())
  const now = nextContentVersion(before)
  const proposed = Object.freeze({ ...before, publishedAt: date, updatedAt: now, lastEditedBy: principal.id })
  const ctx = mutationContext(operationId, principal, type, before, proposed)
  await runValidateHooks(deps.hooks, ctx)
  await runBeforeCommit(deps.hooks, ctx)
  if (type.supports.includes('revisions')) await snapshotRevision(tx, before, principal.id)
  const rows = await tx.execute<{ id: string }>(editorialDateSql(proposed, expected))
  if (rows.length !== 1) throw new ContentLifecycleError('stale-version', 'content changed during date mutation')
  await writeReceipt(tx, { operationId, kind: 'content:date', entryId: id, requestHash: hash, principal, result: { id } })
  await enqueue(tx, deps.outbox, operationId, 'transitioned', id, now)
  return (await readEntry(tx, id))!
}

export interface ContentPasswordDependencies {
  passwords: ContentPasswordAdapter
  hooks?: ContentHooks
  outbox?: ContentOutbox
}
export async function changeContentPassword(
  tx: ContentTransaction,
  id: string,
  input: { operation: 'set'; password: string; expectedUpdatedAt: Date; operationId: string } | { operation: 'clear'; expectedUpdatedAt: Date; operationId: string },
  principal: ContentPrincipal,
  deps: ContentPasswordDependencies,
): Promise<ContentEntry> {
  assertActiveContentTransaction(tx)
  const before = await requireEntry(tx, id)
  const { type, status } = await resolveExactTypeStatus(tx, before)
  authorizeContentAction({ principal, type, status, operation: 'edit', entry: before })
  const expected = exactDate(input.expectedUpdatedAt, 'expectedUpdatedAt')
  const operationId = nonEmptyString(input.operationId, 'operationId', 256)
  const requestIdentity = await requestHash({ id, operation: input.operation, expectedUpdatedAt: expected.toISOString() })
  const replay = await readReceipt(tx, operationId)
  if (replay) {
    const entry = await replayEntry(tx, replay, requestIdentity, principal)
    if (!entry) throw new ContentLifecycleError('operation-conflict', 'recorded password result is unavailable')
    return entry
  }
  if (before.updatedAt.getTime() !== expected.getTime()) throw new ContentLifecycleError('stale-version', 'content changed after caller read it')
  const now = nextContentVersion(before)
  let nextCredential: { credential: string; version: string } | null = null
  if (input.operation === 'set') {
    const password = nonEmptyString(input.password, 'password', 4096)
    const hashed = await deps.passwords.hash(password)
    if (!hashed || typeof hashed.credential !== 'string' || !hashed.credential || typeof hashed.version !== 'string' || !hashed.version) throw new ContentLifecycleError('integrity', 'password adapter returned an invalid credential')
    const current = await tx.execute<{ credentialVersion: string }>(sql`SELECT credential_version AS "credentialVersion" FROM content_password_credentials WHERE entry_id = ${id}`)
    if (current[0]?.credentialVersion === hashed.version) throw new ContentLifecycleError('integrity', 'password replacement must advance the credential version')
    nextCredential = hashed
  }
  const proposed: ContentEntry = Object.freeze({ ...before, passwordProtected: input.operation === 'set', updatedAt: now, lastEditedBy: principal.id })
  const ctx = mutationContext(operationId, principal, type, before, proposed)
  await runValidateHooks(deps.hooks, ctx)
  await runBeforeCommit(deps.hooks, ctx)
  if (nextCredential) {
    await tx.execute(sql`INSERT INTO content_password_credentials (entry_id, credential_version, credential, created_at, updated_at)
      VALUES (${id}, ${nextCredential.version}, ${nextCredential.credential}, ${now.toISOString()}, ${now.toISOString()})
      ON CONFLICT (entry_id) DO UPDATE SET credential_version = excluded.credential_version, credential = excluded.credential, updated_at = excluded.updated_at`)
  } else {
    await tx.execute(sql`DELETE FROM content_password_credentials WHERE entry_id = ${id}`)
  }
  const rows = await tx.execute<{ id: string }>(sql`UPDATE content_entries SET updated_at = ${now.toISOString()}, last_edited_by = ${principal.id}
    WHERE id = ${id} AND updated_at = ${expected.toISOString()} RETURNING id`)
  if (rows.length !== 1) throw new ContentLifecycleError('stale-version', 'content changed during password mutation')
  await writeReceipt(tx, { operationId, kind: `content:password:${input.operation}`, entryId: id, requestHash: requestIdentity, principal, result: { id } })
  await enqueue(tx, deps.outbox, operationId, 'written', id, now)
  return (await readEntry(tx, id))!
}

export async function verifyContentPassword(
  tx: ContentTransaction,
  id: string,
  password: string,
  adapter: ContentPasswordAdapter,
): Promise<string | null> {
  assertActiveContentTransaction(tx)
  const value = nonEmptyString(password, 'password', 4096)
  const rows = await tx.execute<{ credentialVersion: string; credential: string }>(sql`SELECT credential_version AS "credentialVersion", credential FROM content_password_credentials WHERE entry_id = ${id}`)
  const credential = rows[0]
  if (!credential || !await adapter.verify(value, credential.credential)) return null
  return adapter.issueProof(id, credential.credentialVersion)
}

export async function readProtectedContent(
  tx: ContentTransaction,
  id: string,
  principal: ContentPrincipal,
  adapter: ContentPasswordAdapter,
  proof?: string,
): Promise<ProtectedContentRead | null> {
  assertActiveContentTransaction(tx)
  const entry = await readEntry(tx, id)
  if (!entry || entry.deletedAt !== null) return null
  let type: ResolvedContentType, status: ResolvedContentStatus
  try { ({ type, status } = await resolveExactTypeStatus(tx, entry)) } catch { return null }
  try { authorizeContentAction({ principal, type, status, operation: 'read', entry }) } catch { return null }
  if (!entry.passwordProtected) return Object.freeze({ access: 'granted', entry })
  try {
    authorizeContentAction({ principal, type, status, operation: 'readProtected', entry })
    return Object.freeze({ access: 'granted', entry })
  } catch (error) {
    if (!(error instanceof ContentAuthorizationError)) throw error
  }
  const rows = await tx.execute<{ credentialVersion: string }>(sql`SELECT credential_version AS "credentialVersion" FROM content_password_credentials WHERE entry_id = ${id}`)
  const credential = rows[0]
  if (credential && typeof proof === 'string' && proof && await adapter.verifyProof(id, credential.credentialVersion, proof)) return Object.freeze({ access: 'granted', entry })
  const { body: _body, ...metadata } = entry
  return Object.freeze({ access: 'passwordRequired', entry: Object.freeze(metadata) })
}

function tombstoneEntry(snapshot: unknown): Pick<ContentEntry,'id'|'author'|'status'|'visibility'> & { type: string; typeDefinitionRevision: number; statusDefinitionRevision: number } {
  const value = plainObject(typeof snapshot === 'string' ? JSON.parse(snapshot) : snapshot)
  if (typeof value.id !== 'string' || typeof value.author !== 'string' || typeof value.status !== 'string' || typeof value.type !== 'string') throw new ContentLifecycleError('integrity', 'tombstone snapshot is malformed')
  if (value.visibility !== 'public' && value.visibility !== 'private' && value.visibility !== 'members') throw new ContentLifecycleError('integrity', 'tombstone visibility is malformed')
  return {
    id: value.id,
    author: value.author,
    status: value.status,
    visibility: value.visibility,
    type: value.type,
    typeDefinitionRevision: Number(value.typeDefinitionRevision),
    statusDefinitionRevision: Number(value.statusDefinitionRevision),
  }
}

export async function applyPermanentContentDelete(
  tx: ContentTransaction,
  plan: ContentPermanentDeletePlan,
  operationIdInput: string,
  principal: ContentPrincipal,
  deps: ContentPermanentDeleteDependencies,
): Promise<readonly ContentPermanentDeleteResult[]> {
  assertActiveContentTransaction(tx)
  const operationId = nonEmptyString(operationIdInput, 'operationId', 256)
  const hash = await requestHash({ planToken: plan.token })
  const replay = await readReceipt(tx, operationId)
  if (replay) {
    if (replay.requestHash !== hash || replay.principalScope !== principalScope(principal)) throw new ContentLifecycleError('operation-conflict', 'operation id was already used for another delete')
    if (!Array.isArray(replay.result)) throw new ContentLifecycleError('integrity', 'delete receipt is malformed')
    const tombstones = await tx.execute<{ entryId: string; snapshot: unknown }>(sql`
      SELECT entry_id AS "entryId", snapshot FROM content_tombstones WHERE operation_id = ${operationId} ORDER BY entry_id`)
    const byEntry = new Map(tombstones.map((item) => [item.entryId, item]))
    const results: ContentPermanentDeleteResult[] = []
    for (const raw of replay.result) {
      const item = plainObject(raw)
      if (typeof item.id !== 'string' || typeof item.parentDeletionRevisionId !== 'string') throw new ContentLifecycleError('integrity', 'delete receipt item is malformed')
      const tombstone = byEntry.get(item.id)
      if (!tombstone) throw new ContentLifecycleError('integrity', 'delete receipt lost its tombstone')
      const entry = tombstoneEntry(tombstone.snapshot)
      try {
        const [type, status] = await Promise.all([resolveContentType(tx, entry.type), resolveContentStatus(tx, entry.status)])
        authorizeContentAction({ principal, type, status, operation: 'delete', entry })
      } catch {
        throw new ContentLifecycleError('access-denied', 'content is unavailable')
      }
      results.push({ id: item.id, parentDeletionRevisionId: item.parentDeletionRevisionId })
    }
    return Object.freeze(results)
  }

  const current = await preparePermanentContentDelete(tx, plan.selected, principal)
  if (current.token !== plan.token || current.corpusVersion !== plan.corpusVersion || current.authorizationVersion !== plan.authorizationVersion) {
    throw new ContentLifecycleError('stale-version', 'delete hierarchy or authorization changed after preparation')
  }
  if (current.reparent.length !== plan.reparent.length || current.reparent.some((item, index) => {
    const expected = plan.reparent[index]
    return !expected || item.childId !== expected.childId || item.fromParentId !== expected.fromParentId || item.toParentId !== expected.toParentId || item.expectedUpdatedAt.getTime() !== expected.expectedUpdatedAt.getTime()
  })) throw new ContentLifecycleError('stale-version', 'delete reparent plan changed after preparation')

  const selectedEntries = new Map<string, ContentEntry>()
  for (const item of plan.selected) selectedEntries.set(item.id, await requireEntry(tx, item.id))
  const childEntries = new Map<string, ContentEntry>()
  for (const item of plan.reparent) childEntries.set(item.childId, await requireEntry(tx, item.childId))

  for (const item of plan.selected) {
    const before = selectedEntries.get(item.id)!
    const type = await resolveContentType(tx, before.type)
    const ctx = mutationContext(operationId, principal, type, before, null)
    await runValidateHooks(deps.hooks, ctx)
    await runBeforeCommit(deps.hooks, ctx)
  }
  for (const item of plan.reparent) {
    const before = childEntries.get(item.childId)!
    const type = await resolveContentType(tx, before.type)
    const proposed: ContentEntry = Object.freeze({ ...before, parentId: item.toParentId })
    const ctx = mutationContext(operationId, principal, type, before, proposed)
    await runValidateHooks(deps.hooks, ctx)
    await runBeforeCommit(deps.hooks, ctx)
  }

  const now = new Date()
  for (const item of plan.reparent) {
    const rows = await tx.execute<{ id: string }>(sql`UPDATE content_entries SET parent_id = ${item.toParentId}, updated_at = ${now.toISOString()}, last_edited_by = ${principal.id}
      WHERE id = ${item.childId} AND parent_id = ${item.fromParentId} AND updated_at = ${item.expectedUpdatedAt.toISOString()} RETURNING id`)
    if (rows.length !== 1) throw new ContentLifecycleError('stale-version', 'reparented child changed during delete')
  }

  const results: ContentPermanentDeleteResult[] = []
  for (const item of plan.selected) {
    const before = selectedEntries.get(item.id)!
    const tombstoneId = crypto.randomUUID()
    await tx.execute(sql`INSERT INTO content_tombstones
      (id, entry_id, operation_id, type_key, type_definition_revision, status_key, status_definition_revision, snapshot, deleted_at)
      VALUES (${tombstoneId}, ${before.id}, ${operationId}, ${before.type}, ${before.typeDefinitionRevision}, ${before.status}, ${before.statusDefinitionRevision},
        ${JSON.stringify(revisionSnapshot(before))}, ${now.toISOString()})`)
    const deleted = await tx.execute<{ id: string }>(sql`DELETE FROM content_entries WHERE id = ${before.id} AND updated_at = ${item.expectedUpdatedAt.toISOString()} RETURNING id`)
    if (deleted.length !== 1) throw new ContentLifecycleError('stale-version', 'selected content changed during delete')
    results.push({ id: before.id, parentDeletionRevisionId: tombstoneId })
  }
  for (const item of plan.reparent) await enqueue(tx, deps.outbox, operationId, 'reparented', item.childId, now)
  for (const result of results) await enqueue(tx, deps.outbox, operationId, 'deleted', result.id, now)
  await writeReceipt(tx, { operationId, kind: 'content:permanent-delete', requestHash: hash, principal, result: results })
  return Object.freeze(results)
}

const MAX_D1_CONTENT_BIND_BYTES = 1_000_000
const MAX_D1_CONTENT_BATCH_ITEMS = 50
const CONTENT_DELETE_PLAN_TOKEN = /^[0-9a-f]{64}$/
type D1ContentPreparationClient = Pick<D1Client, 'execute' | 'prepare'>
type D1DeleteResult = D1PreparedContribution<readonly ContentPermanentDeleteResult[]>

function assertD1ContentEvidenceBound(evidence: string): void {
  if (new TextEncoder().encode(evidence).length > MAX_D1_CONTENT_BIND_BYTES) {
    throw new ContentLifecycleError('validation', 'content snapshot exceeds the D1 bound-value limit', 'd1BoundValueBytes')
  }
}

function boundedD1ContentJson(value: unknown): string {
  const json = JSON.stringify(value)
  assertD1ContentEvidenceBound(json)
  return json
}

function d1ContentEntrySnapshots(ids: readonly string[], separateBody = false): SQL {
  const bodyEvidence = separateBody ? sql`NULL` : sql`body`
  return sql`SELECT json_object(
    'id', id, 'slug', slug, 'type', type, 'title', title, 'body', ${bodyEvidence}, 'status', status, 'visibility', visibility,
    'publishedAt', published_at, 'author', author, 'createdAt', created_at, 'updatedAt', updated_at,
    'parentId', parent_id, 'menuOrder', menu_order, 'templateKey', template_key, 'excerpt', excerpt,
    'featuredMedia', featured_media, 'commentStatus', comment_status, 'pingStatus', ping_status, 'sticky', sticky,
    'format', format, 'deletedAt', deleted_at, 'lastEditedBy', last_edited_by,
    'typeDefinitionRevision', type_definition_revision, 'statusDefinitionRevision', status_definition_revision,
    'passwordProtected', EXISTS (SELECT 1 FROM content_password_credentials WHERE entry_id = content_entries.id),
    'terms', json((SELECT json_group_array(json(term)) FROM (
      SELECT json_object('id', t.id, 'taxonomy', t.taxonomy, 'slug', t.slug, 'name', t.name,
        'parentId', t.parent_id, 'depth', t.depth) AS term
      FROM content_entry_terms et JOIN content_terms t ON t.id = et.term_id
      WHERE et.entry_id = content_entries.id ORDER BY t.depth, t.name, t.id
    )))
  ) AS evidence ${separateBody ? sql`, body` : sql.empty()}
  FROM content_entries WHERE id IN (SELECT value FROM json_each(${boundedD1ContentJson(ids)}))`
}

export interface ContentD1CommandInput {
  readonly operationId: string
  readonly expectedUpdatedAt: Date
  readonly patch?: ContentUpdatePatch
  readonly date?: Date
  readonly transition?: ContentEntryTransitionInput
  readonly action?: 'trash' | 'restore'
}

export interface ContentD1CreateDependencies extends Omit<ContentWriteDependencies, 'outbox'>, ContentD1PermanentDeleteDependencies {
  /** Contribute a current-state guard for host-owned author, media, or role authority. */
  prepareAuthority?(
    db: Pick<D1Client, 'prepare'>,
    context: ContentMutationContext,
  ): readonly D1BatchItem[] | Promise<readonly D1BatchItem[]>
}

export interface ContentD1CreateResult {
  readonly entry: ContentEntry
  readonly replayed: boolean
}

export interface ContentD1CommandDependencies extends ContentD1CreateDependencies {
  readonly rules?: readonly ContentTransitionRule[]
}

export interface ContentD1CommandResult {
  readonly entry: ContentEntry
  readonly revisionIds: readonly string[]
  readonly replayed: boolean
}

function d1EvidenceMatches(query: SQL, evidence: readonly string[]): SQL {
  const expected = sql`SELECT value AS evidence FROM json_each(${boundedD1ContentJson(evidence)})`
  return sql`NOT EXISTS (SELECT evidence FROM (${query}) EXCEPT ${expected})
    AND NOT EXISTS (${expected} EXCEPT SELECT evidence FROM (${query}))`
}

function d1CommandPin(kind: 'type' | 'status', definition: ResolvedContentType | ResolvedContentStatus): D1DefinitionPin {
  const { key, version, revision, canonicalHash, active } = definition
  return { kind, key, version, revision, canonicalHash, active }
}

function d1CommandChecks(conditions: readonly SQL[]): SQL {
  return sql`SELECT CASE WHEN ${sql.join(conditions.map((condition) => sql`(${condition})`), sql` AND `)}
    THEN 1 ELSE json_extract('not-json', '$') END AS ok`
}

function d1ContentWriteValidation(db: D1ContentPreparationClient): {
  validation: ContentWriteValidation
  termRefs: TermRef[]
  checks: SQL[]
} {
  const checks: SQL[] = []
  const termRefs: TermRef[] = []
  return {
    checks,
    termRefs,
    validation: {
      async terms(type, ids) {
        if (ids.length === 0) return
        const query = sql`SELECT json_object('id', id, 'taxonomy', taxonomy, 'slug', slug, 'name', name,
          'parentId', parent_id, 'depth', depth) AS evidence FROM content_terms
          WHERE id IN (SELECT value FROM json_each(${boundedD1ContentJson(ids)})) ORDER BY depth, name, id`
        const rows = await db.execute<{ evidence: string }>(query)
        const terms = rows.map((row) => Object.freeze(JSON.parse(row.evidence) as TermRef))
        assertAvailableTerms(type, ids, terms)
        termRefs.push(...terms)
        checks.push(d1EvidenceMatches(query, rows.map((row) => row.evidence)))
      },
      async parent(type, entryId, parentId) {
        if (parentId === null || parentId === undefined) return parentId
        nonEmptyString(parentId, 'parentId', 256)
        if (!type.hierarchical) throw new ContentLifecycleError('validation', 'flat content types cannot have parents', 'parentId')
        const query = sql`WITH RECURSIVE path (id, parent, type, deleted) AS (
          SELECT id, parent_id, type, deleted_at FROM content_entries WHERE id = ${parentId}
          UNION
          SELECT entry.id, entry.parent_id, entry.type, entry.deleted_at
          FROM content_entries entry INNER JOIN path ON entry.id = path.parent LIMIT 1002
        ) SELECT json_array(id, parent, type, deleted) AS evidence FROM path`
        const rows = await db.execute<{ evidence: string }>(query)
        const nodes = new Map(rows.map(({ evidence }) => {
          const [id, parent, nodeType, deleted] = JSON.parse(evidence) as [string, string | null, string, string | null]
          return [id, { parent, type: nodeType, deleted }]
        }))
        const seen = new Set<string>()
        let current: string | null = parentId
        while (current !== null) {
          if (current === entryId || seen.has(current) || seen.size > 1_000) {
            throw new ContentHierarchyError('cycle', 'parent hierarchy is cyclic or exceeds the maximum depth')
          }
          seen.add(current)
          const node = nodes.get(current)
          if (!node || node.type !== type.key || node.deleted !== null) {
            throw new ContentHierarchyError('invalid-parent', 'parent is unavailable or belongs to another active hierarchy')
          }
          current = node.parent
        }
        checks.push(d1EvidenceMatches(query, rows.map((row) => row.evidence)))
        return parentId
      },
    },
  }
}

function assertD1CreateBodyBound(body: unknown): void {
  if (typeof body === 'string'
    && (body.length > MAX_D1_CONTENT_BIND_BYTES || new TextEncoder().encode(body).byteLength > MAX_D1_CONTENT_BIND_BYTES)) {
    throw new ContentLifecycleError('validation', 'content body exceeds the D1 bound-value limit', 'body')
  }
}

/** Prepare a canonical create for one host-owned native D1 batch. */
export async function prepareCreateContentEntryD1(
  db: D1ContentPreparationClient,
  input: ContentCreateEntryInput,
  principal: ContentPrincipal,
  deps: ContentD1CreateDependencies,
): Promise<D1PreparedContribution<ContentD1CreateResult>> {
  if (typeof deps?.prepareEffects !== 'function') {
    throw new ContentLifecycleError('capability-unavailable', 'D1 creation requires host-owned prepared effects')
  }
  assertD1CreateBodyBound(input?.body)
  const write = d1ContentWriteValidation(db)
  const { operationId, type, normalized, hash } = await normalizeContentCreate(db, input, principal, deps, write.validation)
  assertD1CreateBodyBound(normalized.body)
  const statuses = await resolveContentStatuses(db)
  const pins = [d1CommandPin('type', type), ...statuses.map(status => d1CommandPin('status', status))]
  boundedD1ContentJson(pins)
  const checks = [
    d1ContentDefinitionGuard(pins),
    sql`(SELECT COUNT(*) FROM content_status_definitions) = ${statuses.length}`,
    ...write.checks,
  ]
  if (normalized.parentId) {
    const query = createParentQuery(normalized.parentId)
    const [parent] = await db.execute<CreateParent>(query)
    authorizeCreateParent(parent, type, statuses, principal)
    const parentEvidence = sql`SELECT json_array(id, type, status, visibility, author, "updatedAt", "deletedAt",
      "typeDefinitionRevision", "statusDefinitionRevision") AS evidence FROM (${query})`
    checks.push(d1EvidenceMatches(parentEvidence, [JSON.stringify([
      parent.id, parent.type, parent.status, parent.visibility, parent.author, parent.updatedAt, parent.deletedAt,
      parent.typeDefinitionRevision, parent.statusDefinitionRevision,
    ])]))
  }

  const preparedDb = Object.freeze({ prepare: db.prepare.bind(db) })
  const externalAuthority = normalized.author !== undefined || Boolean(normalized.featuredMedia)
  async function hostAuthority(ctx: ContentMutationContext): Promise<readonly D1BatchItem[]> {
    const guards = await deps.prepareAuthority?.(preparedDb, ctx) ?? []
    if (!Array.isArray(guards) || (externalAuthority && guards.length === 0) || guards.length >= MAX_D1_CONTENT_BATCH_ITEMS) {
      throw new ContentLifecycleError('capability-unavailable', 'current host authority is unavailable for the D1 batch')
    }
    return guards
  }

  const [journal] = await db.execute<{ kind: string; state: string; payload: string }>(
    sql`SELECT kind, state, payload FROM content_lifecycle_journal WHERE operation_id = ${operationId}`,
  )
  if (journal) {
    const receipt = plainObject(parseJson(journal.payload))
    if (receipt.principalScope !== principalScope(principal)) throw new ContentLifecycleError('access-denied', 'content is unavailable')
    if (journal.kind !== 'content:create' || journal.state !== 'committed' || receipt.requestHash !== hash) {
      throw new ContentLifecycleError('operation-conflict', 'operation id was already used for a different create')
    }
    const { id } = plainObject(receipt.result)
    if (typeof id !== 'string') throw new ContentLifecycleError('integrity', 'create receipt is malformed')
    const snapshot = d1ContentEntrySnapshots([id], true)
    const [row] = await db.execute<{ evidence: string; body: string }>(snapshot)
    if (!row) throw new ContentLifecycleError('access-denied', 'content is unavailable')
    const raw = JSON.parse(row.evidence) as EntryRow & { terms: TermRef[] }
    const entry = entryBase({ ...raw, body: row.body }, raw.terms)
    authorizeCreateReplay(entry, type, statuses, principal)
    assertD1ContentEvidenceBound(row.evidence)
    assertD1CreateBodyBound(row.body)
    checks.push(sql`EXISTS (SELECT 1 FROM (${snapshot}) WHERE evidence = ${row.evidence} AND body = ${row.body})`,
      sql`EXISTS (SELECT 1 FROM content_lifecycle_journal WHERE operation_id = ${operationId}
        AND kind = 'content:create' AND state = 'committed' AND payload = ${journal.payload})`)
    const authority = await hostAuthority(mutationContext(operationId, principal, type, null, entry))
    return Object.freeze({
      items: Object.freeze([db.prepare(d1CommandChecks(checks)), ...authority] as const),
      result: Object.freeze({ entry, replayed: true }),
    })
  }

  const slugExists = sql`SELECT 1 FROM content_entries WHERE type = ${type.key} AND slug = ${normalized.slug}`
  if ((await db.execute(slugExists)).length > 0) {
    throw new ContentLifecycleError('conflict', 'slug already exists for this content type', 'slug')
  }
  const entry = proposedContentCreate(type, initialStatus(type, statuses), normalized, write.termRefs, principal)
  const ctx = mutationContext(operationId, principal, type, null, entry)
  const authority = await hostAuthority(ctx)
  await runValidateHooks(deps.hooks, ctx)
  await runBeforeCommit(deps.hooks, ctx)
  checks.push(sql`NOT EXISTS (${slugExists})`,
    sql`NOT EXISTS (SELECT 1 FROM content_lifecycle_journal WHERE operation_id = ${operationId})`)
  const items: [D1BatchItem, ...D1BatchItem[]] = [
    db.prepare(d1CommandChecks(checks)), ...authority, db.prepare(insertContentSql(entry)), db.prepare(d1AssertPreviousChanges()),
  ]
  if (normalized.termIds?.length) {
    items.push(db.prepare(sql`INSERT INTO content_entry_terms (entry_id, term_id)
      SELECT ${entry.id}, value FROM json_each(${boundedD1ContentJson(normalized.termIds)})`))
  }
  const event = Object.freeze({
    id: await eventId(operationId, 'written', entry.id), version: 1 as const, operationId,
    kind: 'written' as const, entryId: entry.id, occurredAt: entry.createdAt,
  })
  const effects = await deps.prepareEffects(preparedDb, Object.freeze([event]))
  if (!Array.isArray(effects) || effects.length === 0 || items.length + effects.length + 1 > MAX_D1_CONTENT_BATCH_ITEMS) {
    throw new ContentLifecycleError('validation', 'D1 create effects exceed the atomic batch limit or were empty', 'd1Statements')
  }
  const receipt = boundedD1ContentJson({ requestHash: hash, principalScope: principalScope(principal), result: { id: entry.id } })
  const stamp = entry.createdAt.toISOString()
  items.push(...effects, db.prepare(sql`INSERT INTO content_lifecycle_journal
    (id, operation_id, kind, state, entry_id, payload, created_at, updated_at)
    VALUES (${crypto.randomUUID()}, ${operationId}, 'content:create', 'committed', ${entry.id}, ${receipt}, ${stamp}, ${stamp})`))
  return Object.freeze({
    items: Object.freeze(items),
    result: Object.freeze({ entry, replayed: false }),
  })
}

interface D1CommandStep {
  readonly kind: 'update' | 'date' | 'transition' | 'trash' | 'restore'
  readonly before: ContentEntry
  readonly after: ContentEntry
  readonly write: SQL
  readonly scheduleAt?: Date
}

function planD1CommandSteps(
  before: ContentEntry,
  type: ResolvedContentType,
  status: ResolvedContentStatus,
  input: ContentD1CommandInput,
  normalized: NormalizedWrite | undefined,
  terms: TermRef[],
  principal: ContentPrincipal,
  deps: ContentD1CommandDependencies,
  statuses: readonly ResolvedContentStatus[],
): { readonly steps: readonly D1CommandStep[]; readonly finalStatus: ResolvedContentStatus } {
  const steps: D1CommandStep[] = []
  let entry = before
  let finalStatus = status
  function add(
    kind: D1CommandStep['kind'],
    after: ContentEntry,
    write: (value: ContentEntry, expected: Date) => SQL,
    scheduleAt?: Date,
  ): void {
    steps.push({ kind, before: entry, after, write: write(after, entry.updatedAt), ...(scheduleAt ? { scheduleAt } : {}) })
    entry = after
  }
  function statusOrDate(patch: Partial<Pick<ContentEntry, 'status' | 'statusDefinitionRevision' | 'publishedAt'>>): ContentEntry {
    return Object.freeze({ ...entry, ...patch, updatedAt: nextContentVersion(entry), lastEditedBy: principal.id })
  }
  if (normalized) add('update', proposedContentUpdate(entry, normalized, terms, nextContentVersion(entry), principal), updateContentSql)
  if (input.date !== undefined) {
    assertEditorialDateAuthority(entry, type, status, principal)
    assertEditorialDateTime(status, input.date, new Date())
    add('date', statusOrDate({ publishedAt: input.date }), editorialDateSql, status.transitionInput === 'scheduleAt' ? input.date : undefined)
  }
  if (input.transition !== undefined) {
    const decision = transitionDecision(entry, type, status, input.transition, principal, statuses, deps.rules ?? [], new Date())
    finalStatus = decision.target
    add('transition', statusOrDate({ status: finalStatus.key, statusDefinitionRevision: finalStatus.revision, publishedAt: decision.publicationDate }),
      statusLifecycleSql, decision.scheduleAt)
  }
  if (input.action !== undefined) {
    const directive = input.action === 'trash' ? { target: 'trashed', operation: 'delete' } as const : { target: 'draft', operation: 'edit' } as const
    finalStatus = simpleLifecycleTarget(entry, type, status, directive.target, directive.operation, principal, statuses)
    add(input.action, statusOrDate({ status: finalStatus.key, statusDefinitionRevision: finalStatus.revision, publishedAt: null }), statusLifecycleSql)
  }
  return { steps, finalStatus }
}

function decodeD1Command(input: ContentD1CommandInput): ContentD1CommandInput {
  if (!input || typeof input !== 'object') throw new ContentLifecycleError('validation', 'command is required')
  const { patch, action, transition, date } = input
  if (action !== undefined && (action !== 'trash' && action !== 'restore'
    || patch !== undefined || transition !== undefined || date !== undefined)) {
    throw new ContentLifecycleError('validation', 'trash or restore must be the only command step', 'action')
  }
  if (patch === undefined && transition === undefined && date === undefined && action === undefined) {
    throw new ContentLifecycleError('validation', 'command must have at least one step')
  }
  if (patch !== undefined && (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).length === 0)) {
    throw new ContentLifecycleError('validation', 'patch must be a non-empty object', 'patch')
  }
  if (transition !== undefined && (!transition || typeof transition !== 'object' || Array.isArray(transition))) {
    throw new ContentLifecycleError('validation', 'transition must be an object', 'transition')
  }
  const normalized = transition === undefined ? undefined : {
    to: nonEmptyString(transition.to, 'to', 128),
    ...(transition.scheduleAt === undefined ? {} : { scheduleAt: exactDate(transition.scheduleAt, 'scheduleAt') }),
    ...(transition.publishedAt === undefined ? {} : { publishedAt: exactDate(transition.publishedAt, 'publishedAt') }),
  }
  return {
    operationId: nonEmptyString(input.operationId, 'operationId', 256),
    expectedUpdatedAt: exactDate(input.expectedUpdatedAt, 'expectedUpdatedAt'),
    ...(patch === undefined ? {} : { patch }),
    ...(date === undefined ? {} : { date: exactDate(date, 'date') }),
    ...(normalized === undefined ? {} : { transition: normalized }),
    ...(action === undefined ? {} : { action }),
  }
}

/** Prepare one row's ordered canonical changes for a host-owned native D1 batch. */
export async function prepareContentCommandD1(
  db: D1ContentPreparationClient,
  idInput: string,
  inputRaw: ContentD1CommandInput,
  principal: ContentPrincipal,
  deps: ContentD1CommandDependencies,
): Promise<D1PreparedContribution<ContentD1CommandResult>> {
  return prepareD1Command(db, idInput, inputRaw, principal, deps)
}

async function prepareD1Command(
  db: D1ContentPreparationClient,
  idInput: string,
  inputRaw: ContentD1CommandInput,
  principal: ContentPrincipal,
  deps: ContentD1CommandDependencies,
  restore?: { readonly sourceIdentity: string; readonly guard: SQL },
): Promise<D1PreparedContribution<ContentD1CommandResult>> {
  const id = nonEmptyString(idInput, 'id', 256)
  const input = decodeD1Command(inputRaw)
  const { operationId, expectedUpdatedAt: expected } = input
  if (typeof deps?.prepareEffects !== 'function') {
    throw new ContentLifecycleError('capability-unavailable', 'D1 commands require host-owned prepared effects')
  }
  const snapshot = d1ContentEntrySnapshots([id])
  const [row] = await db.execute<{ evidence: string }>(snapshot)
  if (!row) throw new ContentLifecycleError('access-denied', 'content is unavailable')
  const raw = JSON.parse(row.evidence) as EntryRow & { terms: TermRef[] }
  const before = entryBase(raw, raw.terms)
  const { type, status } = await resolveExactTypeStatus(db, before)
  try {
    authorizeContentAction({ principal, type, status, operation: input.action === 'trash' ? 'delete' : 'edit', entry: before })
  } catch {
    throw new ContentLifecycleError('access-denied', 'content is unavailable')
  }
  const preparedDb = Object.freeze({ prepare: db.prepare.bind(db) })
  const validation = d1ContentWriteValidation(db)
  const normalized = input.patch === undefined ? undefined : await normalizeWrite(db, type, input.patch, deps, principal, 'update', id, validation.validation)
  if (normalized) await authorizeAuthorTransfer(before, normalized, principal, deps.authors)
  const externalAuthority = normalized?.author !== undefined || Boolean(normalized?.featuredMedia)
  if (externalAuthority && typeof deps.prepareAuthority !== 'function') {
    throw new ContentLifecycleError('capability-unavailable', 'host authority must participate in the D1 batch')
  }
  const terms = normalized?.termIds === undefined ? before.terms : validation.termRefs
  const pins = [d1CommandPin('type', type), d1CommandPin('status', status)]
  const checks = [
    d1EvidenceMatches(snapshot, [row.evidence]),
    ...validation.checks,
  ]
  if (restore) checks.push(restore.guard)
  const hash = await requestHash({ id, expectedUpdatedAt: expected.toISOString(), patch: normalized,
    date: input.date?.toISOString(), transition: input.transition, action: input.action,
    ...(restore ? { restoreSource: restore.sourceIdentity } : {}) })
  async function hostAuthority(ctx: ContentMutationContext): Promise<readonly D1BatchItem[]> {
    const items = await deps.prepareAuthority?.(preparedDb, ctx) ?? []
    if (!Array.isArray(items) || (externalAuthority && items.length === 0) || items.length >= MAX_D1_CONTENT_BATCH_ITEMS) {
      throw new ContentLifecycleError('capability-unavailable', 'current host authority is unavailable for the D1 batch')
    }
    return items
  }
  const [journal] = await db.execute<{ kind: string; state: string; payload: string }>(
    sql`SELECT kind, state, payload FROM content_lifecycle_journal WHERE operation_id = ${operationId}`,
  )
  if (journal) {
    const receipt = plainObject(parseJson(journal.payload))
    if (receipt.principalScope !== principalScope(principal)) throw new ContentLifecycleError('access-denied', 'content is unavailable')
    if (journal.kind !== 'content:d1-command' || journal.state !== 'committed' || receipt.requestHash !== hash) {
      throw new ContentLifecycleError('operation-conflict', 'operation id was already used for a different command')
    }
    const result = plainObject(receipt.result)
    if (result.id !== id || !Array.isArray(result.revisionIds)
      || result.revisionIds.some((revisionId) => typeof revisionId !== 'string')) {
      throw new ContentLifecycleError('integrity', 'command receipt is malformed')
    }
    if (input.date !== undefined || input.transition !== undefined) {
      const target = input.transition === undefined ? undefined : await resolveContentStatus(db, input.transition.to)
      if (target) pins.push(d1CommandPin('status', target))
      if (input.date !== undefined || target?.published) {
        authorizeContentAction({ principal, type, status, operation: 'publish', entry: before })
      }
    }
    checks.push(sql`EXISTS (SELECT 1 FROM content_lifecycle_journal WHERE operation_id = ${operationId}
      AND kind = 'content:d1-command' AND state = 'committed' AND payload = ${journal.payload})`)
    checks.push(d1ContentDefinitionGuard(pins))
    const replayProposed = normalized ? proposedContentUpdate(before, normalized, terms, before.updatedAt, principal) : before
    const authority = await hostAuthority(mutationContext(operationId, principal, type, before, replayProposed))
    return Object.freeze({
      items: Object.freeze([db.prepare(d1CommandChecks(checks)), ...authority] as const),
      result: Object.freeze({ entry: before, revisionIds: Object.freeze(result.revisionIds as string[]), replayed: true }),
    })
  }
  if (before.updatedAt.getTime() !== expected.getTime()) throw new ContentLifecycleError('stale-version', 'content changed after caller read it')

  const statuses = input.transition || input.action ? await resolveContentStatuses(db) : [status]
  const { steps, finalStatus } = planD1CommandSteps(before, type, status, input, normalized, terms, principal, deps, statuses)
  const proposed = steps.at(-1)!.after
  pins.push(d1CommandPin('status', finalStatus))
  const authority = await hostAuthority(mutationContext(operationId, principal, type, before, proposed))
  checks.push(d1ContentDefinitionGuard(pins), sql`NOT EXISTS (SELECT 1 FROM content_lifecycle_journal WHERE operation_id = ${operationId})`)
  for (const step of steps) {
    if (step.scheduleAt) checks.push(sql`julianday(${step.scheduleAt.toISOString()}) > julianday('now')`)
  }
  const items: [D1BatchItem, ...D1BatchItem[]] = [db.prepare(d1CommandChecks(checks)), ...authority]
  const revisionIds: string[] = []
  const events: Parameters<ContentOutbox['enqueue']>[1][] = []
  for (const step of steps) {
    const stepId = await requestHash({ operationId, id, step: step.kind })
    const ctx = mutationContext(stepId, principal, type, step.before, step.after)
    await runValidateHooks(deps.hooks, ctx)
    await runBeforeCommit(deps.hooks, ctx)
    if (type.supports.includes('revisions')) {
      const revisionId = crypto.randomUUID()
      revisionIds.push(revisionId)
      items.push(db.prepare(sql`INSERT INTO content_revisions
        (id, entry_id, title, body, slug, type, term_ids, snapshot, editor, created_at)
        VALUES (${revisionId}, ${id}, ${step.before.title}, ${step.before.body}, ${step.before.slug}, ${step.before.type},
          ${boundedD1ContentJson(step.before.terms.map((term) => term.id))}, ${boundedD1ContentJson(revisionSnapshot(step.before))},
          ${principal.id}, ${step.after.updatedAt.toISOString()})`))
    }
    items.push(db.prepare(step.write), db.prepare(d1AssertPreviousChanges()))
    if (step.kind === 'update' && normalized?.termIds !== undefined) {
      items.push(
        db.prepare(sql`DELETE FROM content_entry_terms WHERE entry_id = ${id}`),
        db.prepare(sql`INSERT INTO content_entry_terms (entry_id, term_id)
          SELECT ${id}, value FROM json_each(${boundedD1ContentJson(normalized.termIds)})`),
      )
    }
    const kind = step.kind === 'update' ? 'written' : 'transitioned'
    events.push(Object.freeze({ id: await eventId(stepId, kind, id), version: 1, operationId: stepId,
      kind, entryId: id, occurredAt: step.after.updatedAt }))
  }
  const effects = await deps.prepareEffects(preparedDb, Object.freeze(events))
  if (!Array.isArray(effects) || effects.length === 0 || items.length + effects.length + 1 > MAX_D1_CONTENT_BATCH_ITEMS) {
    throw new ContentLifecycleError('validation', 'D1 command effects exceed the atomic batch limit or were empty', 'd1Statements')
  }
  items.push(...effects)
  const receipt = boundedD1ContentJson({ requestHash: hash, principalScope: principalScope(principal), result: { id, revisionIds } })
  const stamp = proposed.updatedAt.toISOString()
  items.push(db.prepare(sql`INSERT INTO content_lifecycle_journal
    (id, operation_id, kind, state, entry_id, payload, created_at, updated_at)
    VALUES (${crypto.randomUUID()}, ${operationId}, 'content:d1-command', 'committed', ${id}, ${receipt}, ${stamp}, ${stamp})`))
  return Object.freeze({
    items: Object.freeze(items),
    result: Object.freeze({ entry: proposed, revisionIds: Object.freeze(revisionIds), replayed: false }),
  })
}

function matchingReparent(
  prepared: ContentPermanentDeletePlan['reparent'],
  current: ContentPermanentDeletePlan['reparent'],
): boolean {
  return prepared.length === current.length && current.every((move, index) => {
    const candidate = prepared[index]
    return candidate && candidate.childId === move.childId && candidate.fromParentId === move.fromParentId
      && candidate.toParentId === move.toParentId && candidate.expectedUpdatedAt instanceof Date
      && candidate.expectedUpdatedAt.getTime() === move.expectedUpdatedAt.getTime()
  })
}

async function replayD1PermanentDelete(
  db: D1ContentPreparationClient,
  operationId: string,
  hash: string,
  principal: ContentPrincipal,
): Promise<D1DeleteResult | undefined> {
  const [stored] = await db.execute<{ kind: string; state: string; payload: string }>(
    sql`SELECT kind, state, payload FROM content_lifecycle_journal WHERE operation_id = ${operationId}`,
  )
  if (!stored) return undefined
  const receipt = plainObject(parseJson(stored.payload))
  if (receipt.principalScope !== principalScope(principal)) {
    throw new ContentLifecycleError('access-denied', 'content is unavailable')
  }
  if (stored.kind !== 'content:permanent-delete' || stored.state !== 'committed' || receipt.requestHash !== hash) {
    throw new ContentLifecycleError('operation-conflict', 'operation id was already used for another delete')
  }
  if (!Array.isArray(receipt.result) || receipt.result.length === 0 || receipt.result.length > 100) {
    throw new ContentLifecycleError('integrity', 'delete receipt is malformed')
  }

  const tombstoneSql = sql`SELECT json_array(id, entry_id, snapshot) AS evidence FROM content_tombstones
    WHERE operation_id = ${operationId}`
  const [tombstones, types, statuses] = await Promise.all([
    db.execute<{ evidence: string }>(tombstoneSql),
    resolveContentTypes(db),
    resolveContentStatuses(db),
  ])
  const entries = new Map(tombstones.map(({ evidence }) => {
    const [id, entryId, snapshot] = JSON.parse(evidence) as [string, string, string]
    return [entryId, { id, snapshot }]
  }))
  const pins: D1DefinitionPin[] = []
  const result = receipt.result.map((raw) => {
    const item = plainObject(raw)
    if (typeof item.id !== 'string' || typeof item.parentDeletionRevisionId !== 'string') {
      throw new ContentLifecycleError('integrity', 'delete receipt item is malformed')
    }
    const tombstone = entries.get(item.id)
    if (tombstone?.id !== item.parentDeletionRevisionId) throw new ContentLifecycleError('integrity', 'delete receipt lost its tombstone')
    const entry = tombstoneEntry(tombstone.snapshot)
    try {
      const type = types.find((candidate) => candidate.key === entry.type)
      const status = statuses.find((candidate) => candidate.key === entry.status)
      if (!type || !status) throw new Error('definition unavailable')
      authorizeContentAction({ principal, type, status, operation: 'delete', entry })
      for (const [kind, definition] of [['type', type], ['status', status]] as const) {
        const { key, version, revision, canonicalHash, active } = definition
        pins.push({ kind, key, version, revision, canonicalHash, active })
      }
    } catch {
      throw new ContentLifecycleError('access-denied', 'content is unavailable')
    }
    return Object.freeze({ id: item.id, parentDeletionRevisionId: item.parentDeletionRevisionId })
  })
  const tombstoneEvidence = boundedD1ContentJson(tombstones.map((row) => row.evidence))
  const guard = db.prepare(sql`WITH actual AS (${tombstoneSql}),
    expected AS (SELECT value AS evidence FROM json_each(${tombstoneEvidence}))
    SELECT CASE WHEN EXISTS (SELECT 1 FROM content_lifecycle_journal
      WHERE operation_id = ${operationId} AND kind = 'content:permanent-delete'
        AND state = 'committed' AND payload = ${stored.payload})
      AND NOT EXISTS (SELECT evidence FROM actual EXCEPT SELECT evidence FROM expected)
      AND NOT EXISTS (SELECT evidence FROM expected EXCEPT SELECT evidence FROM actual)
      AND ${d1ContentDefinitionGuard(pins)}
      THEN 1 ELSE json_extract('not-json', '$') END AS ok`)
  return Object.freeze({ items: Object.freeze([guard] as const), result: Object.freeze(result) })
}

/** Prepare hierarchy, tombstones, host effects and receipt for one native D1 batch. */
export async function prepareApplyPermanentContentDeleteD1(
  db: D1ContentPreparationClient,
  plan: ContentPermanentDeletePlan,
  operationIdInput: string,
  principal: ContentPrincipal,
  deps: ContentD1PermanentDeleteDependencies,
): Promise<D1DeleteResult> {
  const operationId = nonEmptyString(operationIdInput, 'operationId', 256)
  if (!plan || typeof plan.token !== 'string' || !CONTENT_DELETE_PLAN_TOKEN.test(plan.token) || !Array.isArray(plan.reparent)) {
    throw new ContentLifecycleError('validation', 'a prepared delete plan is required', 'plan')
  }
  if (typeof deps?.prepareEffects !== 'function') {
    throw new ContentLifecycleError('capability-unavailable', 'D1 delete requires host-owned prepared effects')
  }
  const hash = await requestHash({ planToken: plan.token })
  const replay = await replayD1PermanentDelete(db, operationId, hash, principal)
  if (replay) return replay

  const current = await readD1PermanentDeleteEvidence(db, plan.selected, principal)
  const { selected, reparent } = current.plan
  if (current.plan.token !== plan.token || current.plan.corpusVersion !== plan.corpusVersion
    || current.plan.authorizationVersion !== plan.authorizationVersion
    || !matchingReparent(plan.reparent, reparent)) {
    throw new ContentLifecycleError('stale-version', 'delete hierarchy or authorization changed after preparation')
  }
  const selectedIds = selected.map((item) => item.id)
  const affectedIds = [...selectedIds, ...reparent.map((move) => move.childId)]
  const snapshot = d1ContentEntrySnapshots(affectedIds)
  const evidence = await db.execute<{ evidence: string }>(snapshot)
  const entries = new Map(evidence.map(({ evidence: json }) => {
    const row = JSON.parse(json) as EntryRow & { terms: TermRef[] }
    return [row.id, entryBase(row, row.terms)]
  }))
  if (entries.size !== affectedIds.length) throw new ContentLifecycleError('access-denied', 'content is unavailable')

  const now = new Date()
  const stamp = now.toISOString()
  const tombstones = selectedIds.map((id) => {
    const before = entries.get(id)!
    return {
      id: crypto.randomUUID(), entryId: id, type: before.type, status: before.status,
      typeRevision: before.typeDefinitionRevision, statusRevision: before.statusDefinitionRevision,
      snapshot: JSON.stringify(revisionSnapshot(before)),
    }
  })
  const result = Object.freeze(tombstones.map(({ id, entryId }) =>
    Object.freeze({ id: entryId, parentDeletionRevisionId: id }),
  ))
  const movedParents = new Map(reparent.map((move) => [move.childId, move.toParentId]))
  for (const id of affectedIds) {
    const before = entries.get(id)!
    const type = current.types.get(before.type)
    const status = current.statuses.get(before.status)
    const toParentId = movedParents.get(id)
    if (!type || type.revision !== before.typeDefinitionRevision
      || !status || status.revision !== before.statusDefinitionRevision || before.deletedAt !== null) {
      throw new ContentLifecycleError('access-denied', 'content is unavailable')
    }
    try {
      authorizeContentAction({ principal, type, status, operation: toParentId === undefined ? 'delete' : 'edit', entry: before })
    } catch {
      throw new ContentLifecycleError('access-denied', 'content is unavailable')
    }
    const proposed = toParentId === undefined ? null : { ...before, parentId: toParentId }
    const ctx = mutationContext(operationId, principal, type, before, proposed)
    await runValidateHooks(deps.hooks, ctx)
    await runBeforeCommit(deps.hooks, ctx)
  }

  const rowEvidence = boundedD1ContentJson(evidence.map((row) => row.evidence))
  const items: [D1BatchItem, ...D1BatchItem[]] = [
    db.prepare(current.guard),
    db.prepare(sql`WITH actual AS (${snapshot}),
      expected AS (SELECT value AS evidence FROM json_each(${rowEvidence}))
      SELECT CASE WHEN
        NOT EXISTS (SELECT evidence FROM actual EXCEPT SELECT evidence FROM expected)
        AND NOT EXISTS (SELECT evidence FROM expected EXCEPT SELECT evidence FROM actual)
        AND NOT EXISTS (SELECT 1 FROM content_lifecycle_journal WHERE operation_id = ${operationId})
        THEN 1 ELSE json_extract('not-json', '$') END AS ok`),
  ]
  if (reparent.length) {
    const moves = boundedD1ContentJson(reparent.map((move) => [move.childId, move.toParentId]))
    items.push(
      db.prepare(sql`WITH moves AS (SELECT json_extract(value, '$[0]') AS id, json_extract(value, '$[1]') AS parent_id
        FROM json_each(${moves}))
        UPDATE content_entries SET parent_id = (SELECT moves.parent_id FROM moves WHERE moves.id = content_entries.id),
          updated_at = ${stamp}, last_edited_by = ${principal.id}
        WHERE id IN (SELECT id FROM moves)`),
      db.prepare(d1AssertPreviousChanges(reparent.length)),
    )
  }
  items.push(
    db.prepare(sql`INSERT INTO content_tombstones
      (id, entry_id, operation_id, type_key, type_definition_revision, status_key, status_definition_revision, snapshot, deleted_at)
      SELECT json_extract(value, '$.id'), json_extract(value, '$.entryId'), ${operationId}, json_extract(value, '$.type'),
        json_extract(value, '$.typeRevision'), json_extract(value, '$.status'), json_extract(value, '$.statusRevision'),
        json_extract(value, '$.snapshot'), ${stamp}
      FROM json_each(${boundedD1ContentJson(tombstones)})`),
    db.prepare(d1AssertPreviousChanges(tombstones.length)),
    db.prepare(sql`DELETE FROM content_entries WHERE id IN (SELECT value FROM json_each(${boundedD1ContentJson(selectedIds)}))`),
    db.prepare(d1AssertPreviousChanges(selectedIds.length)),
  )
  const eventEntryIds = [...reparent.map((move) => move.childId), ...selectedIds]
  const events = await Promise.all(eventEntryIds.map(async (entryId) => {
    const kind = movedParents.has(entryId) ? 'reparented' as const : 'deleted' as const
    return Object.freeze({ id: await eventId(operationId, kind, entryId), version: 1 as const, operationId, kind, entryId, occurredAt: now })
  }))
  const effects = await deps.prepareEffects(Object.freeze({ prepare: db.prepare.bind(db) }), Object.freeze(events))
  if (!Array.isArray(effects) || effects.length === 0 || items.length + effects.length + 1 > MAX_D1_CONTENT_BATCH_ITEMS) {
    throw new ContentLifecycleError('validation', 'D1 delete effects exceed the atomic batch limit or were empty', 'd1Statements')
  }
  items.push(...effects)
  const receipt = boundedD1ContentJson({ requestHash: hash, principalScope: principalScope(principal), result })
  items.push(db.prepare(sql`INSERT INTO content_lifecycle_journal
    (id, operation_id, kind, state, payload, created_at, updated_at)
    VALUES (${crypto.randomUUID()}, ${operationId}, 'content:permanent-delete', 'committed', ${receipt}, ${stamp}, ${stamp})`))
  return Object.freeze({ items: Object.freeze(items), result })
}

function revisionFromRow(row: Record<string, unknown>): ContentRevision {
  const termIdsValue = parseJson(row.termIds)
  const snapshotValue = parseJson(row.snapshot)
  return Object.freeze({
    id: String(row.id), entryId: String(row.entryId), seq: Number(row.seq), title: String(row.title), body: String(row.body),
    slug: String(row.slug), type: String(row.type), termIds: Array.isArray(termIdsValue) ? termIdsValue.map(String) : [],
    ...(snapshotValue && typeof snapshotValue === 'object' && !Array.isArray(snapshotValue) ? { snapshot: snapshotValue as Readonly<Record<string, unknown>> } : {}),
    editor: String(row.editor), createdAt: asDate(row.createdAt as string|Date, 'createdAt'),
  })
}

export async function listContentRevisions(
  tx: ContentTransaction,
  entryId: string,
  principal: ContentPrincipal,
  input: { before?: number; limit?: number } = {},
): Promise<{ items: readonly ContentRevision[]; nextCursor: number | null }> {
  assertActiveContentTransaction(tx)
  const entry = await requireEntry(tx, entryId)
  const { type, status } = await resolveExactTypeStatus(tx, entry)
  authorizeContentAction({ principal, type, status, operation: 'edit', entry })
  if (!type.supports.includes('revisions')) throw new ContentLifecycleError('capability-unavailable', 'revisions are disabled for this content type')
  const limit = input.limit === undefined ? 20 : input.limit
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new ContentLifecycleError('validation', 'limit must be 1..100', 'limit')
  if (input.before !== undefined && (!Number.isSafeInteger(input.before) || input.before < 1)) throw new ContentLifecycleError('validation', 'before must be a positive revision sequence', 'before')
  const rows = await tx.execute<Record<string, unknown>>(input.before === undefined
    ? sql`SELECT id, entry_id AS "entryId", seq, title, body, slug, type, term_ids AS "termIds", snapshot, editor, created_at AS "createdAt"
        FROM content_revisions WHERE entry_id = ${entryId} ORDER BY seq DESC LIMIT ${limit + 1}`
    : sql`SELECT id, entry_id AS "entryId", seq, title, body, slug, type, term_ids AS "termIds", snapshot, editor, created_at AS "createdAt"
        FROM content_revisions WHERE entry_id = ${entryId} AND seq < ${input.before} ORDER BY seq DESC LIMIT ${limit + 1}`)
  const more = rows.length > limit
  const page = more ? rows.slice(0, limit) : rows
  const items = page.map(revisionFromRow)
  return Object.freeze({ items: Object.freeze(items), nextCursor: more ? items[items.length - 1]!.seq : null })
}

async function readAuthorizedContentRevision(tx: ContentTransaction, entryId: string, revisionId: string, principal: ContentPrincipal) {
  assertActiveContentTransaction(tx)
  const entry = await requireEntry(tx, entryId)
  const { type, status } = await resolveExactTypeStatus(tx, entry)
  authorizeContentAction({ principal, type, status, operation: 'edit', entry })
  const rows = await tx.execute<Record<string, unknown>>(contentRevisionRow(entryId, revisionId))
  if (!rows[0]) throw new ContentLifecycleError('access-denied', 'revision is unavailable')
  return { entry, type, revision: revisionFromRow(rows[0]) }
}

export async function getContentRevision(tx: ContentTransaction, entryId: string, revisionId: string, principal: ContentPrincipal): Promise<ContentRevision> {
  return (await readAuthorizedContentRevision(tx, entryId, revisionId, principal)).revision
}

function contentRevisionRow(entryId: string, revisionId: string): SQL {
  return sql`SELECT id, entry_id AS "entryId", seq, title, body, slug, type, term_ids AS "termIds", snapshot,
    editor, created_at AS "createdAt" FROM content_revisions WHERE id = ${revisionId} AND entry_id = ${entryId}`
}

export async function restoreContentRevision(
  tx: ContentTransaction,
  entryId: string,
  revisionId: string,
  input: { expectedUpdatedAt: Date; operationId: string },
  principal: ContentPrincipal,
  deps: ContentWriteDependencies,
): Promise<ContentEntry> {
  const { revision, entry, type } = await readAuthorizedContentRevision(tx, entryId, revisionId, principal)
  return updateContentEntry(tx, entryId, { patch: revisionRestorePatch(revision, type, entry), expectedUpdatedAt: input.expectedUpdatedAt,
    operationId: input.operationId }, principal, deps)
}

function revisionRestorePatch(revision: ContentRevision, type: ResolvedContentType, entry: ContentEntry): ContentUpdatePatch {
  if (!revision.snapshot) throw new ContentLifecycleError('integrity', 'revision predates full snapshot support')
  const snapshot = revision.snapshot
  const supports = new Set(type.supports)
  // Keep the valid empty values in earlier normalized requests without overwriting dormant data.
  const includeTitle = supports.has('title') || entry.title === '' && snapshot.title === ''
  const includeBody = supports.has('editor') || supports.has('blocks') || entry.body === '' && snapshot.body === ''
  const includeParent = type.hierarchical || entry.parentId === null && snapshot.parentId === null
  return {
    slug: String(snapshot.slug),
    ...(includeTitle ? { title: String(snapshot.title) } : {}),
    ...(includeBody ? { body: String(snapshot.body) } : {}),
    ...(supports.has('excerpt') ? { excerpt: String(snapshot.excerpt ?? '') } : {}),
    visibility: snapshot.visibility as ContentVisibility,
    ...(supports.has('author') ? { author: String(snapshot.author) } : {}),
    termIds: Array.isArray(snapshot.termIds) ? snapshot.termIds.map(String) : [],
    ...(includeParent ? { parentId: snapshot.parentId === null ? null : String(snapshot.parentId) } : {}),
    ...(supports.has('pageAttributes') ? { menuOrder: Number(snapshot.menuOrder ?? 0),
      templateKey: snapshot.templateKey === null ? null : String(snapshot.templateKey) } : {}),
    ...(supports.has('featuredImage') ? { featuredMedia: snapshot.featuredMedia === null ? null : snapshot.featuredMedia as ContentMediaRef } : {}),
    ...(supports.has('comments') ? { commentStatus: snapshot.commentStatus as 'open'|'closed' } : {}),
    ...(supports.has('trackbacks') ? { pingStatus: snapshot.pingStatus as 'open'|'closed' } : {}),
    sticky: Boolean(snapshot.sticky),
    ...(supports.has('postFormats') ? { format: snapshot.format === null ? null : String(snapshot.format) } : {}),
  }
}

/** Prepare a canonical revision restore and its undo parent for a host-owned native D1 batch. */
export async function prepareRestoreContentRevisionD1(
  db: D1ContentPreparationClient,
  entryIdInput: string,
  revisionIdInput: string,
  input: { readonly expectedUpdatedAt: Date; readonly operationId: string },
  principal: ContentPrincipal,
  deps: ContentD1CommandDependencies,
): Promise<D1PreparedContribution<ContentD1CommandResult>> {
  const entryId = nonEmptyString(entryIdInput, 'entryId', 256)
  const revisionId = nonEmptyString(revisionIdInput, 'revisionId', 256)
  const entry = await requireEntry(db, entryId)
  const { type, status } = await resolveExactTypeStatus(db, entry)
  try {
    authorizeContentAction({ principal, type, status, operation: 'edit', entry })
  } catch {
    throw new ContentLifecycleError('access-denied', 'revision is unavailable')
  }
  if (!type.supports.includes('revisions')) {
    throw new ContentLifecycleError('capability-unavailable', 'revisions are disabled for this content type')
  }
  const query = sql`SELECT json_object('id', id, 'entryId', "entryId", 'seq', seq, 'title', title, 'body', body,
    'slug', slug, 'type', type, 'termIds', "termIds", 'snapshot', snapshot, 'editor', editor, 'createdAt', "createdAt") AS evidence
    FROM (${contentRevisionRow(entryId, revisionId)}) AS source_revision`
  const [source] = await db.execute<{ evidence: string }>(query)
  if (!source) throw new ContentLifecycleError('access-denied', 'revision is unavailable')
  const revision = revisionFromRow(plainObject(parseJson(source.evidence)))
  const patch = revisionRestorePatch(revision, type, entry)
  const sourceIdentity = await requestHash({ revisionId, evidence: source.evidence })
  return prepareD1Command(db, entryId, { ...input, patch }, principal, deps, {
    sourceIdentity, guard: d1EvidenceMatches(query, [source.evidence]),
  })
}

function autosaveFromValue(value: ContentSchemaValue): ContentAutosave {
  const raw = plainObject(value)
  if (typeof raw.id !== 'string' || typeof raw.entryId !== 'string' || typeof raw.parentRevisionId !== 'string' || typeof raw.createdBy !== 'string' || typeof raw.createdAt !== 'string') throw new ContentLifecycleError('integrity', 'autosave payload is malformed')
  return Object.freeze({ id: raw.id, entryId: raw.entryId, parentRevisionId: raw.parentRevisionId, snapshot: Object.freeze(plainObject(raw.snapshot)) as ContentUpdatePatch, createdAt: asDate(raw.createdAt, 'createdAt'), createdBy: raw.createdBy })
}

export async function createContentAutosave(
  tx: ContentTransaction,
  entryId: string,
  input: { snapshot: ContentUpdatePatch; parentRevisionId: string; operationId: string },
  principal: ContentPrincipal,
  deps: ContentWriteDependencies,
): Promise<ContentAutosave> {
  assertActiveContentTransaction(tx)
  const entry = await requireEntry(tx, entryId)
  const { type, status } = await resolveExactTypeStatus(tx, entry)
  authorizeContentAction({ principal, type, status, operation: 'edit', entry })
  if (type.rest === false || !type.rest.autosaves || !type.rest.revisions || !type.supports.includes('revisions')) throw new ContentLifecycleError('capability-unavailable', 'autosaves are disabled for this content type')
  const normalized = await normalizeWrite(tx, type, input.snapshot, deps, principal, 'update', entryId)
  if (normalized.author !== undefined && normalized.author !== entry.author) {
    if (!deps.authors) throw new ContentLifecycleError('capability-unavailable', 'author authority adapter is required', 'author')
    await deps.authors.assertTransfer(principal, entry.author, normalized.author)
  }
  const revisions = await tx.execute<{ id: string }>(sql`SELECT id FROM content_revisions WHERE id = ${input.parentRevisionId} AND entry_id = ${entryId}`)
  if (!revisions[0]) throw new ContentLifecycleError('validation', 'parent revision is unavailable', 'parentRevisionId')
  const operationId = nonEmptyString(input.operationId, 'operationId', 256)
  const hash = await requestHash({ entryId, parentRevisionId: input.parentRevisionId, snapshot: normalized })
  const replay = await readReceipt(tx, operationId)
  if (replay) {
    if (replay.requestHash !== hash || replay.principalScope !== principalScope(principal)) throw new ContentLifecycleError('operation-conflict', 'autosave operation id was reused')
    return autosaveFromValue(replay.result)
  }
  const now = new Date()
  const autosave: ContentAutosave = Object.freeze({ id: crypto.randomUUID(), entryId, parentRevisionId: input.parentRevisionId, snapshot: Object.freeze(normalized), createdAt: now, createdBy: principal.id })
  const payload: LifecycleReceipt = { requestHash: hash, principalScope: principalScope(principal), result: schemaValue({ ...autosave, createdAt: now.toISOString() }) }
  await tx.execute(sql`INSERT INTO content_lifecycle_journal (id, operation_id, kind, entry_id, state, payload, created_at, updated_at)
    VALUES (${autosave.id}, ${operationId}, 'content:autosave', ${entryId}, 'committed', ${JSON.stringify(payload)}, ${now.toISOString()}, ${now.toISOString()})`)
  return autosave
}

export async function getContentAutosave(tx: ContentTransaction, entryId: string, autosaveId: string, principal: ContentPrincipal): Promise<ContentAutosave> {
  assertActiveContentTransaction(tx)
  const entry = await requireEntry(tx, entryId)
  const { type, status } = await resolveExactTypeStatus(tx, entry)
  authorizeContentAction({ principal, type, status, operation: 'edit', entry })
  const rows = await tx.execute<ReceiptRow>(sql`SELECT payload FROM content_lifecycle_journal WHERE id = ${autosaveId} AND entry_id = ${entryId} AND kind = 'content:autosave'`)
  if (!rows[0]) throw new ContentLifecycleError('access-denied', 'autosave is unavailable')
  const payload = typeof rows[0].payload === 'string' ? JSON.parse(rows[0].payload) : rows[0].payload
  const receipt = plainObject(payload)
  return autosaveFromValue(receipt.result as ContentSchemaValue)
}

export async function restoreContentAutosave(
  tx: ContentTransaction,
  entryId: string,
  autosaveId: string,
  input: { expectedUpdatedAt: Date; operationId: string },
  principal: ContentPrincipal,
  deps: ContentWriteDependencies,
): Promise<ContentEntry> {
  const autosave = await getContentAutosave(tx, entryId, autosaveId, principal)
  return updateContentEntry(tx, entryId, { patch: autosave.snapshot, expectedUpdatedAt: input.expectedUpdatedAt, operationId: input.operationId }, principal, deps)
}
