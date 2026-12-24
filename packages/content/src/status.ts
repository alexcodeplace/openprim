import { sql } from 'drizzle-orm'
import { canonicalContentMigrationHash } from './canonical-hash.js'
import {
  ContentDefinitionError,
  executeContentDefinitionCreation,
  planCreateContentDefinition,
  type ContentDefinitionCreation,
  type ContentDefinitionExecutor,
} from './registry.js'
import type {
  ContentDefinitionAuthorization,
  OnDefinitionChange,
} from './definition-lifecycle.js'
import type { Actor } from '@openprim/util/actor'
import { finishedImport, readRows, type ContentSqlReader } from './rows.js'

export type ContentStatusDateLabel = 'published' | 'scheduled' | 'lastModified' | 'created'
export type ContentStatusTransitionInput = 'none' | 'scheduleAt' | 'publishedAt'

export interface ContentStatusDefinition {
  key: string
  label: string
  published: boolean
  internal: boolean
  excludeFromSearch: boolean
  publiclyQueryable: boolean
  showInAdminAll: boolean
  showInAdminStatusFilter: boolean
  dateLabel: ContentStatusDateLabel
  transitionInput: ContentStatusTransitionInput
  position?: number
}

export type CodeContentStatus = ContentStatusDefinition & { readonly origin: 'code' }
export interface ResolvedContentStatus extends ContentStatusDefinition {
  readonly origin: 'code' | 'db'
  readonly version: number
  readonly revision: number
  readonly active: boolean
  readonly canonicalHash: string
  readonly shadowedDbVersion?: number
}
export type ContentStatusPatch = Partial<Omit<ContentStatusDefinition, 'key'>>
export type ContentStatusChangeStrategy = { kind: 'reject' } | { kind: 'map'; targetStatusKey: string }

const STATUS_KEY = /^[a-z][a-z0-9_-]{0,63}$/
const DATE_LABELS = new Set<ContentStatusDateLabel>(['published', 'scheduled', 'lastModified', 'created'])
const TRANSITION_INPUTS = new Set<ContentStatusTransitionInput>(['none', 'scheduleAt', 'publishedAt'])

function invalid(detail: string, field?: string): never {
  throw new ContentDefinitionError('invalid-definition', detail, field)
}

function bounded(value: unknown, field: string, max = 256): string {
  if (typeof value !== 'string') invalid('must be a string', field)
  const normalized = value.trim()
  if (normalized.length === 0 || normalized.length > max) invalid(`must contain 1..${max} characters`, field)
  return normalized
}

export function normalizeContentStatusDefinition(definition: ContentStatusDefinition): ContentStatusDefinition {
  if (typeof definition?.key !== 'string' || !STATUS_KEY.test(definition.key)) invalid('must be a stable lowercase machine key', 'key')
  if (!DATE_LABELS.has(definition.dateLabel)) invalid('unknown date label', 'dateLabel')
  if (!TRANSITION_INPUTS.has(definition.transitionInput)) invalid('unknown transition input', 'transitionInput')
  if (definition.transitionInput === 'scheduleAt' && definition.key !== 'scheduled') {
    invalid('scheduleAt is reserved for the scheduled status', 'transitionInput')
  }
  if (definition.transitionInput === 'publishedAt' && !definition.published) {
    invalid('publishedAt requires a published status', 'transitionInput')
  }
  if (definition.dateLabel === 'scheduled' && definition.transitionInput !== 'scheduleAt') {
    invalid('scheduled date label requires scheduleAt input', 'dateLabel')
  }
  if (definition.position !== undefined && (!Number.isSafeInteger(definition.position) || !Number.isFinite(definition.position))) {
    invalid('must be a safe integer', 'position')
  }
  return Object.freeze({
    key: definition.key,
    label: bounded(definition.label, 'label'),
    published: Boolean(definition.published),
    internal: Boolean(definition.internal),
    excludeFromSearch: Boolean(definition.excludeFromSearch),
    publiclyQueryable: Boolean(definition.publiclyQueryable),
    showInAdminAll: Boolean(definition.showInAdminAll),
    showInAdminStatusFilter: Boolean(definition.showInAdminStatusFilter),
    dateLabel: definition.dateLabel,
    transitionInput: definition.transitionInput,
    ...(definition.position === undefined ? {} : { position: definition.position }),
  })
}

export function defineContentStatus(definition: ContentStatusDefinition): CodeContentStatus {
  return Object.freeze({ ...normalizeContentStatusDefinition(definition), origin: 'code' as const })
}

/** The usual statuses: draft, scheduled, published and trashed. */
export function defaultContentStatuses(): CodeContentStatus[] {
  const hidden = { published: false, internal: false, excludeFromSearch: true, publiclyQueryable: false, showInAdminAll: true, showInAdminStatusFilter: true, transitionInput: 'none' } as const
  return [
    { ...hidden, key: 'draft', label: 'Draft', dateLabel: 'lastModified' as const },
    { ...hidden, key: 'scheduled', label: 'Scheduled', dateLabel: 'scheduled' as const, transitionInput: 'scheduleAt' as const },
    { ...hidden, key: 'published', label: 'Published', published: true, excludeFromSearch: false, publiclyQueryable: true, dateLabel: 'published' as const, transitionInput: 'publishedAt' as const },
    { ...hidden, key: 'trashed', label: 'In the trash', internal: true, showInAdminAll: false, dateLabel: 'lastModified' as const },
  ].map(defineContentStatus)
}

export const wordsOf = (key: string) => key.replaceAll(/[-_]+/g, ' ').trim().replace(/\b\p{L}/gu, (letter) => letter.toUpperCase())

/** For a status that older entries have and the code doesn't. Visitors don't see them. */
export const plainStatus = (key: string): ContentStatusDefinition => ({
  key, label: wordsOf(key), published: false, internal: false, excludeFromSearch: true, publiclyQueryable: false,
  showInAdminAll: true, showInAdminStatusFilter: true, dateLabel: 'lastModified', transitionInput: 'none',
})

interface StatusRow extends Record<string, unknown> {
  key: string
  origin: string
  version: number | string
  currentRevision: number | string
  canonicalHash: string
  definition: unknown
  active: boolean | number | string
  shadowedDbVersion: number | string | null
}

function bool(value: unknown): boolean {
  return value === true || value === 1 || value === '1'
}

function parseStatus(value: unknown): ContentStatusDefinition {
  const parsed = typeof value === 'string' ? JSON.parse(value) as unknown : value
  return normalizeContentStatusDefinition(parsed as ContentStatusDefinition)
}

async function statusRows(db: ContentSqlReader, key?: string, onlyFinished = false): Promise<readonly StatusRow[]> {
  const where = sql` WHERE ${key === undefined ? sql`true` : sql`key = ${key}`}${onlyFinished ? sql` AND ${finishedImport('content_status_definitions')}` : sql.empty()}`
  return readRows<StatusRow>(db, sql`SELECT key, origin, version, current_revision AS "currentRevision", canonical_hash AS "canonicalHash", definition, active, shadowed_db_version AS "shadowedDbVersion" FROM content_status_definitions${where}`)
}

export async function resolveContentStatuses(
  db: ContentSqlReader,
  opts: { codeStatuses?: readonly CodeContentStatus[] } = {},
): Promise<ResolvedContentStatus[]> {
  return resolveStatusRows(await statusRows(db, undefined, true), opts)
}

async function resolveStatusRows(
  rows: readonly StatusRow[],
  opts: { codeStatuses?: readonly CodeContentStatus[] },
): Promise<ResolvedContentStatus[]> {
  const code = new Map((opts.codeStatuses ?? []).map((definition) => [definition.key, defineContentStatus(definition)]))
  const dbRows = new Map(rows.map((row) => [row.key, row]))
  const resolved: ResolvedContentStatus[] = []

  for (const definition of code.values()) {
    const collision = dbRows.get(definition.key)
    resolved.push(Object.freeze({
      ...definition,
      active: true,
      version: collision?.origin === 'code' ? Number(collision.version) : 1,
      revision: collision?.origin === 'code' ? Number(collision.currentRevision) : 1,
      canonicalHash: await canonicalContentMigrationHash(definition),
      ...(collision && collision.origin !== 'code' ? { shadowedDbVersion: Number(collision.version) } : {}),
    }))
  }

  for (const row of rows) {
    if (code.has(row.key)) continue
    const definition = parseStatus(row.definition)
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
      || left.label.localeCompare(right.label)
      || left.key.localeCompare(right.key))
}

export async function resolveContentStatus(
  db: ContentSqlReader,
  key: string,
  opts: { codeStatuses?: readonly CodeContentStatus[] } = {},
): Promise<ResolvedContentStatus> {
  const [status] = await resolveStatusRows(await statusRows(db, key, true), {
    codeStatuses: opts.codeStatuses?.filter(definition => definition.key === key),
  })
  if (!status || status.key !== key) throw new ContentDefinitionError('definition-not-found', 'content status is not registered')
  return status
}

export function planCreateContentStatus(
  db: ContentDefinitionExecutor,
  actor: Actor,
  input: { definition: ContentStatusDefinition; operationId: string },
  authorization: ContentDefinitionAuthorization,
  opts: { codeStatuses?: readonly CodeContentStatus[] },
): Promise<ContentDefinitionCreation<ResolvedContentStatus>> {
  if (!input.definition || typeof input.definition !== 'object' || Array.isArray(input.definition)) {
    invalid('must be an object', 'definition')
  }
  const definition = normalizeContentStatusDefinition(input.definition)
  return planCreateContentDefinition(db, actor, { ...input, kind: 'status', definition, code: opts.codeStatuses }, authorization,
    (normalized, canonicalHash) => ({ ...normalized, origin: 'db', version: 1, revision: 1, active: true, canonicalHash }))
}

export async function createContentStatus(
  db: ContentDefinitionExecutor,
  actor: Actor,
  input: { definition: ContentStatusDefinition; operationId: string },
  authorization: ContentDefinitionAuthorization,
  onChange: OnDefinitionChange | undefined,
  opts: { codeStatuses?: readonly CodeContentStatus[] } = {},
): Promise<ResolvedContentStatus> {
  return executeContentDefinitionCreation(db, await planCreateContentStatus(db, actor, input, authorization, opts), onChange)
}

export const __contentStatusInternals = /* @__PURE__ */ Object.freeze({ statusRows, parseStatus, bool })
