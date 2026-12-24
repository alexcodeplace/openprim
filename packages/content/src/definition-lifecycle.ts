import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import { canonicalContentMigrationHash } from './canonical-hash.js'
import { CONTENT_HIERARCHY_MAX_DEPTH } from './hierarchy.js'
import { ENTITY_TYPE } from './model.js'
import { assertActiveContentTransaction, type ContentSchemaValue, type ContentTransaction } from './schema.js'
import { compileContentRoutes, ContentRouteError } from './routes.js'
import { followDefinition, lockContentDefinitions, readRows, saveAlong } from './rows.js'
import { removeAssignments } from '@openprim/taxonomy/sql'
import type { Actor } from '@openprim/util/actor'
import {
  ContentDefinitionError,
  __contentRegistryInternals,
  defineContentType,
  definitionReceiptInsert,
  definitionVersionInsert,
  normalizeContentTypeDefinition,
  principalScope,
  readDefinitionReceipt,
  resolveContentType,
  writeDefinitionReceipt,
  type CodeContentType,
  type ContentDefinitionExecutor,
  type ContentFeature,
  type ContentTypeDefinition,
  type ContentTypePatch,
  type ResolvedContentType,
} from './registry.js'
import {
  __contentStatusInternals,
  defineContentStatus,
  normalizeContentStatusDefinition,
  resolveContentStatus,
  type CodeContentStatus,
  type ContentStatusChangeStrategy,
  type ContentStatusDefinition,
  type ContentStatusPatch,
  type ResolvedContentStatus,
} from './status.js'
import { planTypeReassignment, type ContentTypeReassignmentCompatibility, type TypeReassignmentOptions } from './type-reassignment.js'

export type ContentDefinitionAction =
  | 'createType'
  | 'createStatus'
  | 'changeType'
  | 'changeStatus'
  | 'reconcileCode'
  | 'restoreBackup'

export interface ContentDefinitionAuthorization {
  assert(
    tx: ContentDefinitionExecutor,
    actor: Actor,
    action: ContentDefinitionAction,
    definitionKey?: string,
  ): Promise<{ policyVersion: string }>
}

export interface ContentDefinitionImpact {
  token: string
  definitionKey: string
  expectedVersion: number
  authorizationPolicyVersion: string
  corpusVersion: string
  corpusHash: string
  affectedCounts: Readonly<Record<string, number>>
  incompatibilities: readonly string[]
}

export type ContentTypeChangeStrategy =
  | { kind: 'reject' }
  | { kind: 'deactivate' }
  | { kind: 'mapStatus'; mappings: Readonly<Record<string, string>> }
  | { kind: 'detachTaxonomies'; taxonomyKeys: readonly string[] }
  | { kind: 'flattenHierarchy' }
  | { kind: 'retainDormantFeatureData'; features: readonly ContentFeature[] }
  | { kind: 'purgeFeatureData'; features: readonly ContentFeature[]; backupId: string }
  | { kind: 'reassignType'; targetTypeKey: string }

export type ContentDefinitionEvent =
  | {
      id: string
      version: 1
      kind: 'codeRegistryReconciled'
      operationId: string
      userId: string
      fromVersion: string
      toVersion: string
      changedKeys: readonly string[]
      strategiesHash: string
      authorizationPolicyVersion: string
      corpusHashes: readonly string[]
      affectedCounts: Readonly<Record<string, number>>
      backupIds: readonly string[]
      impactToken?: string
      nextCanonicalHash?: string
    }
  | {
      id: string
      version: 1
      kind: 'dbDefinitionCreated'
      operationId: string
      userId: string
      definitionKind: 'type' | 'status'
      definitionKey: string
      definitionHash: string
      revision: number
      authorizationPolicyVersion: string
    }
  | {
      id: string
      version: 1
      kind: 'dbDefinitionChanged'
      operationId: string
      userId: string
      definitionKind: 'type' | 'status'
      definitionKey: string
      action: 'update' | 'deactivate' | 'delete'
      strategyHash: string
      impactToken: string
      authorizationPolicyVersion: string
      corpusVersion: string
      corpusHash: string
      affectedCounts: Readonly<Record<string, number>>
      backupIds: readonly string[]
    }
  | {
      id: string
      version: 1
      kind: 'backupRestored'
      operationId: string
      userId: string
      manifestId: string
      destinationCorpusHash: string
      restoredCounts: Readonly<Record<string, number>>
      authorizationPolicyVersion: string
    }

/**
 * Hears of every change of a content type or status. The queries it returns are saved together with the change, or not at all. It is asked
 * before anything is saved, and on D1 once more when somebody else was faster. So do nothing else in it.
 */
export type OnDefinitionChange = (event: ContentDefinitionEvent) => readonly SQLWrapper[]

export interface ContentBackupManifest {
  id: string
  scopeHash: string
  corpusVersion: string
  corpusHash: string
  itemCounts: Readonly<Record<string, number>>
  byteCount: number
  immutable: true
}
export interface ContentBackupSnapshot {
  readonly manifest: ContentBackupManifest
  readonly payload: ContentSchemaValue
}
export interface ContentBackupStore {
  verify(
    tx: ContentDefinitionExecutor,
    backupId: string,
    scopeHash: string,
    corpusVersion: string,
    corpusHash: string,
    expectedCounts: Readonly<Record<string, number>>,
  ): Promise<ContentBackupManifest>
  read(tx: ContentDefinitionExecutor, manifest: ContentBackupManifest): Promise<ContentBackupSnapshot>
}
export interface ContentDestructiveDependencies { backups: ContentBackupStore }
export interface ContentBackupRestoreResult {
  operationId: string
  manifestId: string
  destinationCorpusHash: string
  restoredCounts: Readonly<Record<string, number>>
}

interface CorpusRow extends Record<string, unknown> {
  id: string
  status: string
  parentId: string | null
  menuOrder: number | string
  templateKey: string | null
  excerpt: string
  featuredMedia: unknown
  commentStatus: string
  pingStatus: string
  sticky: boolean | number
  format: string | null
  deletedAt: string | Date | null
  updatedAt: string | Date
}

export interface StoredImpactPlan {
  readonly definitionKind: 'type' | 'status'
  readonly key: string
  readonly expectedVersion: number
  readonly policyVersion: string
  readonly corpusVersion: string
  readonly corpusHash: string
  readonly affectedCounts: Readonly<Record<string, number>>
  readonly incompatibilities: readonly string[]
  readonly request: ContentSchemaValue
  readonly strategyHash: string
}

function asSchemaValue(value: unknown): ContentSchemaValue {
  return JSON.parse(JSON.stringify(value)) as ContentSchemaValue
}

function parsePayload<T>(value: unknown): T {
  return (typeof value === 'string' ? JSON.parse(value) : value) as T
}

function countValue(value: unknown): number {
  if (typeof value === 'number') return value
  if (typeof value === 'bigint') return Number(value)
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value)
  throw new ContentDefinitionError('invalid-receipt', 'adapter returned a non-numeric count')
}

async function typeCorpus(db: ContentDefinitionExecutor, key: string, includeRevisionPins = false): Promise<readonly CorpusRow[]> {
  const pins = includeRevisionPins
    ? sql`, type_definition_revision AS "typeDefinitionRevision", status_definition_revision AS "statusDefinitionRevision"`
    : sql``
  return readRows<CorpusRow>(db, sql`SELECT id, status, parent_id AS "parentId", menu_order AS "menuOrder",
    template_key AS "templateKey", excerpt, featured_media AS "featuredMedia", comment_status AS "commentStatus",
    ping_status AS "pingStatus", sticky, format, deleted_at AS "deletedAt", updated_at AS "updatedAt"${pins}
    FROM content_entries WHERE type = ${key} ORDER BY id`)
}

async function statusCorpus(db: ContentDefinitionExecutor, key: string, includeRevisionPins = false): Promise<readonly { id: string; type: string; updatedAt: string | Date }[]> {
  const pins = includeRevisionPins
    ? sql`, type_definition_revision AS "typeDefinitionRevision", status_definition_revision AS "statusDefinitionRevision"`
    : sql``
  return readRows<{ id: string; type: string; updatedAt: string | Date }>(db, sql`
    SELECT id, type, updated_at AS "updatedAt"${pins} FROM content_entries WHERE status = ${key} ORDER BY id`)
}

async function corpusEvidence(rows: readonly Record<string, unknown>[]): Promise<{ version: string; hash: string }> {
  const canonical = rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value instanceof Date ? value.toISOString() : value])))
  const hash = await canonicalContentMigrationHash(canonical)
  return { version: `sha256:${hash}`, hash }
}

function removed<T>(before: readonly T[] | undefined, after: readonly T[] | undefined): T[] {
  const next = new Set(after ?? [])
  return (before ?? []).filter((item) => !next.has(item))
}

function validateStrategies(strategies: readonly ContentTypeChangeStrategy[]): void {
  if (!Array.isArray(strategies) || strategies.length === 0) {
    throw new ContentDefinitionError('strategy-conflict', 'at least one strategy is required')
  }
  for (const strategy of strategies) {
    if (!strategy || typeof strategy !== 'object' ||
        !['reject', 'deactivate', 'mapStatus', 'detachTaxonomies', 'flattenHierarchy',
          'retainDormantFeatureData', 'purgeFeatureData', 'reassignType'].includes(strategy.kind)) {
      throw new ContentDefinitionError('invalid-definition', 'unknown content type change strategy', 'strategies')
    }
    if (strategy.kind === 'mapStatus') {
      if (!strategy.mappings || typeof strategy.mappings !== 'object' || Array.isArray(strategy.mappings) ||
          Object.keys(strategy.mappings).length === 0 ||
          Object.entries(strategy.mappings).some(([from, to]) => !/^[a-z][a-z0-9_-]{0,63}$/.test(from) ||
            typeof to !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(to))) {
        throw new ContentDefinitionError('invalid-definition', 'status mappings require valid source and target status keys', 'strategies')
      }
    }
    if (strategy.kind === 'detachTaxonomies') {
      assertDistinctStrategyKeys(strategy.taxonomyKeys, 'taxonomyKeys')
    }
    if (strategy.kind === 'reassignType' && (typeof strategy.targetTypeKey !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(strategy.targetTypeKey))) {
      throw new ContentDefinitionError('invalid-definition', 'reassignment requires a valid destination type key', 'strategies')
    }
    if (strategy.kind === 'purgeFeatureData' || strategy.kind === 'retainDormantFeatureData') {
      assertDistinctStrategyKeys(strategy.features, 'features')
      if (strategy.kind === 'purgeFeatureData' &&
          (typeof strategy.backupId !== 'string' || !strategy.backupId.trim() || strategy.backupId.length > 256)) {
        throw new ContentDefinitionError('backup-required', 'feature purge requires a valid backup ID', 'backupId')
      }
    }
  }
  if (strategies.some((strategy) => strategy.kind === 'reject') && strategies.length !== 1) {
    throw new ContentDefinitionError('strategy-conflict', 'reject must be the sole strategy')
  }
  const singular = new Set<string>()
  for (const strategy of strategies) {
    const category = strategy.kind === 'mapStatus' ? 'status'
      : strategy.kind === 'flattenHierarchy' ? 'hierarchy'
        : strategy.kind === 'reassignType' || strategy.kind === 'deactivate' ? 'lifecycle'
          : undefined
    if (category && singular.has(category)) throw new ContentDefinitionError('strategy-conflict', `multiple ${category} strategies are not allowed`)
    if (category) singular.add(category)
  }
}

async function typeReassignmentTarget(
  db: ContentDefinitionExecutor, actor: Actor, authorization: ContentDefinitionAuthorization,
  source: string, policyVersion: string, strategies: readonly ContentTypeChangeStrategy[], deleting: boolean,
  patch: ContentTypePatch | null | undefined,
): Promise<string | undefined> {
  const reassignment = strategies.find(strategy => strategy.kind === 'reassignType')
  if (!reassignment) return
  const target = reassignment.targetTypeKey
  if (!deleting || strategies.length !== 1 || target === source || (patch && Object.keys(patch).length !== 0)) {
    throw new ContentDefinitionError('strategy-conflict', 'reassignment requires deletion with a single distinct destination and no definition patch')
  }
  const authority = await authorization.assert(db, actor, 'changeType', target)
  if (authority.policyVersion !== policyVersion) throw new ContentDefinitionError('authorization-drift', 'reassignment authority policy differs by type')
  return target
}

function assertDistinctStrategyKeys(value: unknown, field: string): asserts value is readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || new Set(value).size !== value.length ||
      value.some(key => typeof key !== 'string' || !key.trim() || key.length > 128)) {
    throw new ContentDefinitionError('invalid-definition', 'strategy keys must be distinct bounded strings', field)
  }
}

function typeStrategyCoverage(
  request: Pick<ReturnType<typeof requestRecord>, 'strategies'>,
  current: ResolvedContentType,
  next: ContentTypeDefinition,
  impact: StoredImpactPlan,
): void {
  const { strategies } = request
  const statusMapping = strategies.find(strategy => strategy.kind === 'mapStatus')
  const detached = new Set<string>()
  const handledFeatures = new Set<string>()
  const removedTaxonomies = removed(current.taxonomies, next.taxonomies)
  const removedFeatures = removed(current.supports, next.supports)
  const clearsParents = strategies.some(strategy => strategy.kind === 'flattenHierarchy' ||
    (strategy.kind === 'purgeFeatureData' && strategy.features.includes('pageAttributes')))
  for (const strategy of strategies) {
    if (strategy.kind === 'detachTaxonomies') {
      for (const taxonomy of strategy.taxonomyKeys) {
        if (!removedTaxonomies.includes(taxonomy)) {
          throw new ContentDefinitionError('strategy-conflict', `taxonomy ${taxonomy} is retained by the updated type`)
        }
        detached.add(taxonomy)
      }
    }
    if (strategy.kind === 'retainDormantFeatureData' || strategy.kind === 'purgeFeatureData') {
      for (const feature of strategy.features) {
        if (!removedFeatures.includes(feature) || handledFeatures.has(feature)) {
          throw new ContentDefinitionError('strategy-conflict', `feature ${feature} requires one applicable strategy`)
        }
        handledFeatures.add(feature)
      }
    }
  }
  const hasStrategy = (kind: ContentTypeChangeStrategy['kind']) => strategies.some(strategy => strategy.kind === kind)
  for (const issue of impact.incompatibilities) {
    if (issue === 'hierarchy' && clearsParents) continue
    if (issue === 'deactivate-with-entries' && hasStrategy('deactivate')) continue
    if (issue === 'delete-with-entries' && hasStrategy('reassignType')) continue
    if (issue.startsWith('status:') && statusMapping && Object.hasOwn(statusMapping.mappings, issue.slice(7))) continue
    if (issue.startsWith('taxonomy:') && detached.has(issue.slice(9))) continue
    if (issue.startsWith('feature:') && handledFeatures.has(issue.slice(8))) continue
    throw new ContentDefinitionError('strategy-conflict', `no strategy covers the ${issue} incompatibility`)
  }
}

function typeImpactCounts(current: ResolvedContentType, next: ContentTypeDefinition, rows: readonly CorpusRow[]): { counts: Record<string, number>; incompatibilities: string[] } {
  const counts: Record<string, number> = { entries: rows.length }
  const incompatibilities: string[] = []
  const sourceStatuses = current.statusKeys ?? [...new Set(rows.map(row => row.status))]
  for (const status of next.statusKeys ? removed(sourceStatuses, next.statusKeys) : []) {
    const count = rows.filter((row) => row.status === status).length
    counts[`status:${status}`] = count
    if (count > 0) incompatibilities.push(`status:${status}`)
  }
  if (current.hierarchical && !next.hierarchical) {
    const count = rows.filter((row) => row.parentId !== null).length
    counts.hierarchy = count
    if (count > 0) incompatibilities.push('hierarchy')
  }
  for (const feature of removed(current.supports, next.supports)) {
    let count = 0
    if (feature === 'excerpt') count = rows.filter((row) => row.excerpt.length > 0).length
    else if (feature === 'featuredImage') count = rows.filter((row) => row.featuredMedia !== null).length
    else if (feature === 'pageAttributes') count = rows.filter((row) => row.parentId !== null || Number(row.menuOrder) !== 0 || row.templateKey !== null).length
    else if (feature === 'postFormats') count = rows.filter((row) => row.format !== null).length
    else count = rows.length
    counts[`feature:${feature}`] = count
    if (count > 0) incompatibilities.push(`feature:${feature}`)
  }
  const routeNarrowed = (current.publiclyQueryable && !next.publiclyQueryable)
    || (current.rest !== false && next.rest === false)
    || (current.hasArchive !== false && next.hasArchive === false)
    || (current.rewrite !== false && next.rewrite === false)
  if (routeNarrowed && rows.length > 0) {
    counts.routing = rows.length
    incompatibilities.push('routing')
  }
  return { counts, incompatibilities }
}

async function storeImpact(db: ContentDefinitionExecutor, plan: StoredImpactPlan): Promise<string> {
  const token = await canonicalContentMigrationHash(plan)
  const operationId = `impact:${token}`
  const existing = await readRows<{ payload: unknown }>(db, sql`SELECT payload FROM content_lifecycle_journal WHERE operation_id = ${operationId}`)
  if (existing.length === 0) {
    await db.execute(definitionImpactInsert(plan, operationId))
  }
  return token
}

export function definitionImpactInsert(plan: StoredImpactPlan, operationId: string): SQL {
  const now = new Date().toISOString()
  return sql`INSERT INTO content_lifecycle_journal (id, operation_id, kind, definition_kind, definition_key, definition_revision, state, payload, created_at, updated_at)
    VALUES (${crypto.randomUUID()}, ${operationId}, 'definition-impact', ${plan.definitionKind}, ${plan.key}, ${plan.expectedVersion}, 'prepared', ${JSON.stringify(plan)}, ${now}, ${now})`
}

async function readImpact(db: ContentDefinitionExecutor, token: string): Promise<StoredImpactPlan> {
  const rows = await readRows<{ payload: unknown; definitionKind: string; definitionKey: string; definitionRevision: number }>(db, sql`SELECT
    payload, definition_kind AS "definitionKind", definition_key AS "definitionKey", definition_revision AS "definitionRevision"
    FROM content_lifecycle_journal WHERE operation_id = ${`impact:${token}`} AND kind = 'definition-impact' AND state = 'prepared'`)
  if (!rows[0]) throw new ContentDefinitionError('stale-impact', 'impact token is unknown or expired')
  const row = rows[0]
  let plan: StoredImpactPlan
  try { plan = parsePayload<StoredImpactPlan>(row.payload) }
  catch { throw new ContentDefinitionError('stale-impact', 'impact token bytes do not match stored plan') }
  if (!plan || await canonicalContentMigrationHash(plan) !== token || plan.definitionKind !== row.definitionKind ||
      plan.key !== row.definitionKey || plan.expectedVersion !== row.definitionRevision) {
    throw new ContentDefinitionError('stale-impact', 'impact token bytes do not match stored plan')
  }
  return plan
}

function strategyHash(strategies: unknown): Promise<string> {
  return canonicalContentMigrationHash(strategies)
}

export interface ContentTypePreviewInput {
  key: string
  expectedVersion: number
  patch?: ContentTypePatch
  deactivate?: boolean
  delete?: boolean
  strategies: readonly ContentTypeChangeStrategy[]
}

export interface ContentTypeApplyInput {
  impactToken: string
  operationId: string
  strategies: readonly ContentTypeChangeStrategy[]
}

interface TypeTaxonomyAssignment extends Record<string, unknown> {
  entryId: string
  termId: string
  taxonomy: string
}

async function typeImpactEvidence(
  db: ContentDefinitionExecutor,
  current: ResolvedContentType,
  next: ContentTypeDefinition,
  includeRevisionPins = false,
) {
  const rows = await typeCorpus(db, current.key, includeRevisionPins)
  const impact = typeImpactCounts(current, next, rows)
  const taxonomies = removed(current.taxonomies, next.taxonomies)
  const assignments = taxonomies.length ? await readRows<TypeTaxonomyAssignment>(db, sql`SELECT
    assignment.entity_id AS "entryId", assignment.term_id AS "termId", term.taxonomy
    FROM taxonomy_assignments AS assignment JOIN taxonomy_terms AS term ON term.id = assignment.term_id
    WHERE assignment.entity_type = ${ENTITY_TYPE} AND assignment.entity_id IN (SELECT CAST(id AS text) FROM content_entries WHERE type = ${current.key})
    ORDER BY assignment.entity_id, assignment.term_id`) : []
  for (const taxonomy of taxonomies) {
    const count = assignments.filter(assignment => assignment.taxonomy === taxonomy).length
    impact.counts[`taxonomy:${taxonomy}`] = count
    if (count > 0) impact.incompatibilities.push(`taxonomy:${taxonomy}`)
  }
  const evidence = await corpusEvidence([...rows, ...assignments])
  return { rows, impact, evidence }
}

async function planTypeImpact(
  db: ContentDefinitionExecutor,
  actor: Actor,
  input: ContentTypePreviewInput,
  authorization: ContentDefinitionAuthorization,
  opts: TypeReassignmentOptions,
): Promise<StoredImpactPlan> {
  validateStrategies(input.strategies)
  const { policyVersion } = await authorization.assert(db, actor, 'changeType', input.key)
  const target = await typeReassignmentTarget(db, actor, authorization, input.key, policyVersion, input.strategies, Boolean(input.delete), input.patch)
  const current = await resolveContentType(db, input.key, opts)
  if (current.origin === 'code') throw new ContentDefinitionError('code-definition-owned', 'code definitions can only change through reconciliation')
  if (current.version !== input.expectedVersion) throw new ContentDefinitionError('stale-definition', 'expected version does not match current definition')
  const next = normalizeContentTypeDefinition({ ...current, ...(input.patch ?? {}), key: current.key, active: input.deactivate || input.delete ? false : current.active })
  const { rows, impact, evidence } = await typeImpactEvidence(db, current, next)
  const reassignment = target ? await planTypeReassignment(db, current, target, opts) : undefined
  if ((input.deactivate || input.delete) && rows.length > 0) impact.incompatibilities.push(input.delete ? 'delete-with-entries' : 'deactivate-with-entries')
  return {
    definitionKind: 'type', key: input.key, expectedVersion: input.expectedVersion, policyVersion,
    corpusVersion: evidence.version, corpusHash: evidence.hash,
    affectedCounts: Object.freeze({ ...impact.counts }), incompatibilities: Object.freeze([...new Set(impact.incompatibilities)].sort()),
    request: asSchemaValue({ patch: input.patch ?? null, deactivate: Boolean(input.deactivate), delete: Boolean(input.delete), strategies: input.strategies,
      ...(reassignment ? { reassignmentEvidence: reassignment.evidence } : {}) }),
    strategyHash: await strategyHash(input.strategies),
  }
}

export async function previewContentTypeChange(
  db: ContentDefinitionExecutor,
  actor: Actor,
  input: ContentTypePreviewInput,
  authorization: ContentDefinitionAuthorization,
  opts: TypeReassignmentOptions = {},
): Promise<ContentDefinitionImpact> {
  const plan = await planTypeImpact(db, actor, input, authorization, opts)
  return definitionImpactResult(plan, await storeImpact(db, plan))
}

function requestRecord(plan: StoredImpactPlan): {
  patch: ContentTypePatch | null
  deactivate: boolean
  delete: boolean
  strategies: readonly ContentTypeChangeStrategy[]
  reassignmentEvidence?: string
} {
  return plan.request as unknown as {
    patch: ContentTypePatch | null
    deactivate: boolean
    delete: boolean
    strategies: readonly ContentTypeChangeStrategy[]
    reassignmentEvidence?: string
  }
}

async function verifyBackups(
  db: ContentDefinitionExecutor,
  plan: StoredImpactPlan,
  strategies: readonly ContentTypeChangeStrategy[],
  destructive?: ContentDestructiveDependencies,
): Promise<readonly string[]> {
  const purges = strategies.filter((strategy): strategy is Extract<ContentTypeChangeStrategy, { kind: 'purgeFeatureData' }> => strategy.kind === 'purgeFeatureData')
  if (purges.length === 0) return Object.freeze([])
  if (!destructive) throw new ContentDefinitionError('backup-required', 'purge requires destructive backup dependencies')
  const ids: string[] = []
  for (const purge of purges) {
    const expectedCounts = Object.fromEntries(purge.features.map((feature) => [`feature:${feature}`, plan.affectedCounts[`feature:${feature}`] ?? 0]))
    const scopeHash = await canonicalContentMigrationHash({ definitionKey: plan.key, features: [...purge.features].sort(), policyVersion: plan.policyVersion, corpusVersion: plan.corpusVersion, corpusHash: plan.corpusHash })
    const manifest = await destructive.backups.verify(db, purge.backupId, scopeHash, plan.corpusVersion, plan.corpusHash, expectedCounts)
    if (!manifest || manifest.immutable !== true || manifest.id !== purge.backupId || manifest.scopeHash !== scopeHash ||
        manifest.corpusVersion !== plan.corpusVersion || manifest.corpusHash !== plan.corpusHash ||
        !Number.isSafeInteger(manifest.byteCount) || manifest.byteCount < 0 ||
        !matchesBackupCounts(manifest.itemCounts, expectedCounts)) {
      throw new ContentDefinitionError('backup-mismatch', 'backup manifest does not match the bound destructive scope')
    }
    ids.push(manifest.id)
  }
  return Object.freeze(ids.sort())
}

function matchesBackupCounts(actual: unknown, expected: Readonly<Record<string, number>>): boolean {
  if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false
  const counts = actual as Readonly<Record<string, unknown>>
  const entries = Object.entries(expected)
  return Object.keys(counts).length === entries.length &&
    entries.every(([key, value]) => Object.hasOwn(counts, key) && counts[key] === value)
}

async function matchesStoredDefinitionHash(definition: unknown, expectedHash: string): Promise<boolean> {
  try {
    return await canonicalContentMigrationHash(parsePayload(definition)) === expectedHash
  } catch {
    return false
  }
}

async function planTypeStrategyWrites(
  db: ContentDefinitionExecutor,
  key: string,
  strategies: readonly ContentTypeChangeStrategy[],
  opts: { codeTypes?: readonly CodeContentType[]; codeStatuses?: readonly CodeContentStatus[]; nextType?: ContentTypeDefinition },
): Promise<readonly SQL[]> {
  const statements: SQL[] = []
  for (const strategy of strategies) {
    if (strategy.kind === 'reject' || strategy.kind === 'deactivate' || strategy.kind === 'retainDormantFeatureData') continue
    if (strategy.kind === 'mapStatus') {
      const mappings = []
      for (const [from, to] of Object.entries(strategy.mappings).sort(([a], [b]) => a.localeCompare(b))) {
        const target = await resolveContentStatus(db, to, { codeStatuses: opts.codeStatuses })
        if (!target.active) throw new ContentDefinitionError('strategy-conflict', `target status ${to} is inactive`)
        if (opts.nextType) {
          const source = await resolveContentStatus(db, from, { codeStatuses: opts.codeStatuses })
          if (from === to || (opts.nextType.statusKeys && !opts.nextType.statusKeys.includes(to)) ||
              source.published !== target.published || source.transitionInput !== target.transitionInput ||
              source.publiclyQueryable !== target.publiclyQueryable || source.internal !== target.internal) {
            throw new ContentDefinitionError('strategy-conflict', 'status mapping requires a compatible target allowed by the updated type')
          }
          const [version] = await readRows<{ canonicalHash: string; definition: unknown }>(db, sql`SELECT canonical_hash AS "canonicalHash", definition
            FROM content_definition_versions WHERE definition_kind = 'status' AND definition_key = ${target.key} AND revision = ${target.revision}`)
          if (version?.canonicalHash !== target.canonicalHash ||
              !await matchesStoredDefinitionHash(version.definition, target.canonicalHash)) {
            throw new ContentDefinitionError('strategy-conflict', 'status mapping target has no current immutable revision')
          }
        }
        mappings.push({ from, to, revision: target.revision })
      }
      if (mappings.length > 0) {
        const sources = sql.join(mappings.map(({ from }) => sql`${from}`), sql`, `)
        const statuses = sql.join(mappings.map(({ from, to }) => sql`WHEN ${from} THEN ${to}`), sql` `)
        const revisions = sql.join(mappings.map(({ from, revision }) => sql`WHEN ${from} THEN ${revision}`), sql` `)
        statements.push(sql`UPDATE content_entries SET status = CASE status ${statuses} ELSE status END,
          status_definition_revision = CASE status ${revisions} ELSE status_definition_revision END
          WHERE type = ${key} AND status IN (${sources})`)
      }
    } else if (strategy.kind === 'flattenHierarchy') {
      statements.push(sql`UPDATE content_entries SET parent_id = NULL WHERE type = ${key} AND parent_id IS NOT NULL`)
    } else if (strategy.kind === 'detachTaxonomies') {
      for (const taxonomy of [...new Set(strategy.taxonomyKeys)].sort()) {
        statements.push(removeAssignments(ENTITY_TYPE, sql`SELECT id FROM content_entries WHERE type = ${key}`, { taxonomy }))
      }
    } else if (strategy.kind === 'purgeFeatureData') {
      for (const feature of strategy.features) {
        if (feature === 'excerpt') statements.push(sql`UPDATE content_entries SET excerpt = '' WHERE type = ${key}`)
        else if (feature === 'featuredImage') statements.push(sql`UPDATE content_entries SET featured_media = NULL WHERE type = ${key}`)
        else if (feature === 'pageAttributes') statements.push(sql`UPDATE content_entries SET parent_id = NULL, menu_order = 0, template_key = NULL WHERE type = ${key}`)
        else if (feature === 'postFormats') statements.push(sql`UPDATE content_entries SET format = NULL WHERE type = ${key}`)
        else throw new ContentDefinitionError('unsupported-capability', `purge requires a feature storage contribution for ${feature}`)
      }
    } else if (strategy.kind === 'reassignType') {
      throw new ContentDefinitionError('unsupported-capability', 'reassignment requires guarded compatibility evidence')
    }
  }
  return statements
}

interface ContentTypeChangePlan {
  result: ResolvedContentType | null
  mutation?: { strategies: readonly SQL[]; statements: readonly SQL[]; event: ContentDefinitionEvent; key: string; delete: boolean }
}

type ContentTypeApplyOptions = TypeReassignmentOptions & {
  destructive?: ContentDestructiveDependencies
}

async function planContentTypeChange(
  db: ContentDefinitionExecutor,
  actor: Actor,
  input: ContentTypeApplyInput,
  authorization: ContentDefinitionAuthorization,
  opts: ContentTypeApplyOptions,
  lock?: () => Promise<void>,
): Promise<ContentTypeChangePlan> {
  validateStrategies(input.strategies)
  await authorization.assert(db, actor, 'changeType')
  const plan = await readImpact(db, input.impactToken)
  if (plan.definitionKind !== 'type') throw new ContentDefinitionError('stale-impact', 'impact token belongs to another definition kind')
  const { policyVersion } = await authorization.assert(db, actor, 'changeType', plan.key)
  await lock?.()
  if (policyVersion !== plan.policyVersion) throw new ContentDefinitionError('authorization-drift', 'authorization policy changed after preview')
  if (await strategyHash(input.strategies) !== plan.strategyHash) throw new ContentDefinitionError('stale-impact', 'strategies differ from preview')
  if (!plan.request || typeof plan.request !== 'object' || !Object.hasOwn(plan.request, 'strategies') ||
      Object.hasOwn(plan.request, 'codeReconciliation')) {
    throw new ContentDefinitionError('stale-impact', 'impact token belongs to another definition action')
  }

  const request = requestRecord(plan)
  const target = await typeReassignmentTarget(db, actor, authorization, plan.key, policyVersion, input.strategies, request.delete, request.patch)

  const scope = principalScope(actor)
  const requestHash = await canonicalContentMigrationHash({ impactToken: input.impactToken, strategies: input.strategies })
  const replay = await readDefinitionReceipt(db, input.operationId, 'definition:change:type')
  if (replay) {
    if (replay.requestHash !== requestHash || replay.principalScope !== scope) throw new ContentDefinitionError('operation-conflict', 'operation id was already used for different bytes or scope')
    return { result: replay.result === null ? null : Object.freeze(replay.result as unknown as ResolvedContentType) }
  }

  const current = await resolveContentType(db, plan.key, { codeTypes: opts.codeTypes })
  if (current.origin === 'code') throw new ContentDefinitionError('code-definition-owned', 'code definition became effective after preview')
  if (current.version !== plan.expectedVersion) throw new ContentDefinitionError('stale-impact', 'definition version changed after preview')
  const next = normalizeContentTypeDefinition({ ...current, ...(request.patch ?? {}), key: current.key, active: request.deactivate || request.delete ? false : current.active })
  const { evidence } = await typeImpactEvidence(db, current, next)
  if (evidence.hash !== plan.corpusHash || evidence.version !== plan.corpusVersion) throw new ContentDefinitionError('stale-impact', 'affected corpus changed after preview')

  typeStrategyCoverage(request, current, next, plan)
  const reassignment = target ? await planTypeReassignment(db, current, target, opts) : undefined
  if (reassignment?.evidence !== request.reassignmentEvidence) throw new ContentDefinitionError('stale-impact', 'reassignment compatibility changed after preview')
  const strategyStatements = reassignment ? [reassignment.statement]
    : await planTypeStrategyWrites(db, plan.key, input.strategies, { ...opts, nextType: next })
  const backups = await verifyBackups(db, plan, input.strategies, opts.destructive)

  const version = current.version + 1
  const revision = current.revision + 1
  const canonicalHash = await canonicalContentMigrationHash(next)
  const statements = [definitionVersionInsert({ kind: 'type', key: current.key, revision, canonicalHash, definition: next as unknown as ContentSchemaValue, origin: 'db' })]
  let result: ResolvedContentType | null
  if (request.delete) {
    statements.push(sql`DELETE FROM content_type_definitions WHERE key = ${current.key} AND version = ${current.version}`)
    result = null
  } else {
    const now = new Date().toISOString()
    statements.push(sql`UPDATE content_type_definitions SET version = ${version}, current_revision = ${revision}, active = ${next.active}, canonical_hash = ${canonicalHash}, definition = ${JSON.stringify(next)}, updated_at = ${now} WHERE key = ${current.key} AND version = ${current.version}`)
    statements.push(followDefinition('type', current.key))
    result = Object.freeze({ ...next, origin: 'db', version, revision, canonicalHash })
  }

  statements.push(definitionReceiptInsert({ operationId: input.operationId, kind: 'definition:change:type', payload: { requestHash, principalScope: scope, result: result as unknown as ContentSchemaValue } }))
  const event: ContentDefinitionEvent = {
    id: crypto.randomUUID(), version: 1, kind: 'dbDefinitionChanged', operationId: input.operationId,
    userId: actor.userId, definitionKind: 'type', definitionKey: current.key,
    action: request.delete ? 'delete' : request.deactivate ? 'deactivate' : 'update', strategyHash: plan.strategyHash,
    impactToken: input.impactToken, authorizationPolicyVersion: policyVersion, corpusVersion: plan.corpusVersion,
    corpusHash: plan.corpusHash, affectedCounts: plan.affectedCounts, backupIds: backups,
  }
  return { result, mutation: { strategies: strategyStatements, statements, event, key: plan.key, delete: request.delete } }
}

export async function applyContentTypeChange(
  db: ContentDefinitionExecutor,
  actor: Actor,
  input: ContentTypeApplyInput,
  authorization: ContentDefinitionAuthorization,
  onChange: OnDefinitionChange | undefined,
  opts: ContentTypeApplyOptions = {},
): Promise<ResolvedContentType | null> {
  const { result, mutation } = await planContentTypeChange(db, actor, input, authorization, opts, () => lockContentDefinitions(db, 'type'))
  if (mutation) {
    for (const statement of mutation.strategies) await db.execute(statement)
    if (mutation.delete) {
      const remaining = await readRows<{ count: unknown }>(db, sql`SELECT COUNT(*) AS count FROM content_entries WHERE type = ${mutation.key}`)
      if (countValue(remaining[0]?.count ?? 0) > 0) {
        throw new ContentDefinitionError('strategy-conflict', 'delete requires zero references or complete reassignment')
      }
    }
    for (const statement of mutation.statements) await db.execute(statement)
    await saveAlong(db, onChange?.(mutation.event))
  }
  return result
}

// These frozen tables hold local functions and can be dropped when their lifecycle is unused.
export const __contentTypeChangeInternals = /* @__PURE__ */ Object.freeze({ planTypeImpact, planContentTypeChange })

export interface ContentStatusPreviewInput {
  key: string
  expectedVersion: number
  patch?: ContentStatusPatch
  deactivate?: boolean
  delete?: boolean
  strategy: ContentStatusChangeStrategy
}

export interface ContentStatusApplyInput {
  impactToken: string
  operationId: string
  strategy: ContentStatusChangeStrategy
}

async function planStatusImpact(
  db: ContentDefinitionExecutor,
  actor: Actor,
  input: ContentStatusPreviewInput,
  authorization: ContentDefinitionAuthorization,
  opts: { codeStatuses?: readonly CodeContentStatus[] },
): Promise<StoredImpactPlan> {
  const { policyVersion } = await authorization.assert(db, actor, 'changeStatus', input.key)
  const current = await resolveContentStatus(db, input.key, opts)
  if (current.origin === 'code') throw new ContentDefinitionError('code-definition-owned', 'code statuses can only change through reconciliation')
  if (current.version !== input.expectedVersion) throw new ContentDefinitionError('stale-definition', 'expected version does not match current status')
  normalizeContentStatusDefinition({ ...current, ...(input.patch ?? {}), key: current.key })
  const rows = await statusCorpus(db, input.key)
  const evidence = await corpusEvidence(rows as unknown as readonly Record<string, unknown>[])
  const counts = Object.freeze({ entries: rows.length })
  const incompatibilities = Object.freeze(rows.length > 0 && (input.delete || input.deactivate || input.patch !== undefined) ? ['status-in-use'] : [])
  return {
    definitionKind: 'status', key: input.key, expectedVersion: input.expectedVersion, policyVersion,
    corpusVersion: evidence.version, corpusHash: evidence.hash, affectedCounts: counts, incompatibilities,
    request: asSchemaValue({ patch: input.patch ?? null, deactivate: Boolean(input.deactivate), delete: Boolean(input.delete), strategy: input.strategy }),
    strategyHash: await strategyHash(input.strategy),
  }
}

export function definitionImpactResult(plan: StoredImpactPlan, token: string): ContentDefinitionImpact {
  const { key, expectedVersion, policyVersion, corpusVersion, corpusHash, affectedCounts, incompatibilities } = plan
  return Object.freeze({ token, definitionKey: key, expectedVersion, authorizationPolicyVersion: policyVersion,
    corpusVersion, corpusHash, affectedCounts, incompatibilities })
}

export async function previewContentStatusChange(
  db: ContentDefinitionExecutor,
  actor: Actor,
  input: ContentStatusPreviewInput,
  authorization: ContentDefinitionAuthorization,
  opts: { codeStatuses?: readonly CodeContentStatus[] } = {},
): Promise<ContentDefinitionImpact> {
  const plan = await planStatusImpact(db, actor, input, authorization, opts)
  return definitionImpactResult(plan, await storeImpact(db, plan))
}

interface ContentStatusChangePlan {
  result: ResolvedContentStatus | null
  mutation?: { statements: readonly SQL[]; event: ContentDefinitionEvent }
}

async function planContentStatusChange(
  db: ContentDefinitionExecutor,
  actor: Actor,
  input: ContentStatusApplyInput,
  authorization: ContentDefinitionAuthorization,
  opts: { codeStatuses?: readonly CodeContentStatus[] },
  lock?: () => Promise<void>,
): Promise<ContentStatusChangePlan> {
  await authorization.assert(db, actor, 'changeStatus')
  const plan = await readImpact(db, input.impactToken)
  if (plan.definitionKind !== 'status') throw new ContentDefinitionError('stale-impact', 'impact token belongs to another definition kind')
  const { policyVersion } = await authorization.assert(db, actor, 'changeStatus', plan.key)
  await lock?.()
  if (policyVersion !== plan.policyVersion) throw new ContentDefinitionError('authorization-drift', 'authorization policy changed after preview')
  if (await strategyHash(input.strategy) !== plan.strategyHash) throw new ContentDefinitionError('stale-impact', 'strategy differs from preview')
  const scope = principalScope(actor)
  const requestHash = await canonicalContentMigrationHash({ impactToken: input.impactToken, strategy: input.strategy })
  const replay = await readDefinitionReceipt(db, input.operationId, 'definition:change:status')
  if (replay) {
    if (replay.requestHash !== requestHash || replay.principalScope !== scope) throw new ContentDefinitionError('operation-conflict', 'operation id was already used for different bytes or scope')
    return { result: replay.result === null ? null : Object.freeze(replay.result as unknown as ResolvedContentStatus) }
  }
  const current = await resolveContentStatus(db, plan.key, opts)
  if (current.origin === 'code') throw new ContentDefinitionError('code-definition-owned', 'code status became effective after preview')
  if (current.version !== plan.expectedVersion) throw new ContentDefinitionError('stale-impact', 'status version changed after preview')
  const rows = await statusCorpus(db, plan.key)
  const evidence = await corpusEvidence(rows as unknown as readonly Record<string, unknown>[])
  if (evidence.hash !== plan.corpusHash) throw new ContentDefinitionError('stale-impact', 'status corpus changed after preview')
  const request = plan.request as unknown as { patch: ContentStatusPatch | null; deactivate: boolean; delete: boolean; strategy: ContentStatusChangeStrategy }

  const statements: SQL[] = []
  if (rows.length > 0) {
    if (input.strategy.kind === 'reject') throw new ContentDefinitionError('strategy-conflict', 'status is still referenced')
    const target = await resolveContentStatus(db, input.strategy.targetStatusKey, opts)
    if (!target.active || target.key === current.key) throw new ContentDefinitionError('strategy-conflict', 'status mapping target must be another active status')
    statements.push(sql`UPDATE content_entries SET status = ${target.key}, status_definition_revision = ${target.revision} WHERE status = ${current.key}`)
  }

  const next = normalizeContentStatusDefinition({ ...current, ...(request.patch ?? {}), key: current.key })
  const version = current.version + 1
  const revision = current.revision + 1
  const canonicalHash = await canonicalContentMigrationHash(next)
  statements.push(definitionVersionInsert({ kind: 'status', key: current.key, revision, canonicalHash, definition: next as unknown as ContentSchemaValue, origin: 'db' }))
  let result: ResolvedContentStatus | null
  if (request.delete) {
    statements.push(sql`DELETE FROM content_status_definitions WHERE key = ${current.key} AND version = ${current.version}`)
    result = null
  } else {
    const active = request.deactivate ? false : current.active
    const persisted = { ...next, active }
    const now = new Date().toISOString()
    statements.push(sql`UPDATE content_status_definitions SET version = ${version}, current_revision = ${revision}, active = ${active}, canonical_hash = ${canonicalHash}, definition = ${JSON.stringify(next)}, updated_at = ${now} WHERE key = ${current.key} AND version = ${current.version}`)
    result = Object.freeze({ ...persisted, origin: 'db', version, revision, canonicalHash })
  }
  statements.push(definitionReceiptInsert({ operationId: input.operationId, kind: 'definition:change:status', payload: { requestHash, principalScope: scope, result: result as unknown as ContentSchemaValue } }))
  const event: ContentDefinitionEvent = {
    id: crypto.randomUUID(), version: 1, kind: 'dbDefinitionChanged', operationId: input.operationId, userId: actor.userId,
    definitionKind: 'status', definitionKey: current.key, action: request.delete ? 'delete' : request.deactivate ? 'deactivate' : 'update',
    strategyHash: plan.strategyHash, impactToken: input.impactToken, authorizationPolicyVersion: policyVersion,
    corpusVersion: plan.corpusVersion, corpusHash: plan.corpusHash, affectedCounts: plan.affectedCounts, backupIds: [],
  }
  return { result, mutation: { statements, event } }
}

export async function applyContentStatusChange(
  db: ContentDefinitionExecutor,
  actor: Actor,
  input: ContentStatusApplyInput,
  authorization: ContentDefinitionAuthorization,
  onChange: OnDefinitionChange | undefined,
  opts: { codeStatuses?: readonly CodeContentStatus[] } = {},
): Promise<ResolvedContentStatus | null> {
  const { result, mutation } = await planContentStatusChange(db, actor, input, authorization, opts, () => lockContentDefinitions(db, 'status'))
  if (mutation) {
    for (const statement of mutation.statements) await db.execute(statement)
    await saveAlong(db, onChange?.(mutation.event))
  }
  return result
}

export const __contentStatusChangeInternals = /* @__PURE__ */ Object.freeze({
  planStatusImpact, planContentStatusChange,
})

export interface CodeContentRegistrySnapshot {
  version: string
  types: readonly CodeContentType[]
  statuses: readonly CodeContentStatus[]
}
export interface ContentCodeReconciliationPlan {
  token: string
  fromVersion: string
  nextCanonicalHash: string
  typeImpacts: readonly ContentDefinitionImpact[]
  statusImpacts: readonly ContentDefinitionImpact[]
}

interface StoredCodeReconciliationPlan {
  readonly currentVersion: string
  readonly nextCanonicalHash: string
  readonly policyVersion: string
  readonly next: CodeContentRegistrySnapshot
  readonly typeStrategies: Readonly<Record<string, readonly ContentTypeChangeStrategy[]>>
  readonly statusStrategies: Readonly<Record<string, ContentStatusChangeStrategy>>
  readonly typeImpacts: readonly ContentDefinitionImpact[]
  readonly statusImpacts: readonly ContentDefinitionImpact[]
}

async function currentCodeRegistryVersion(db: ContentDefinitionExecutor): Promise<string> {
  const types = (await __contentRegistryInternals.definitionRows(db, 'type'))
    .filter((row) => row.origin === 'code')
    .map((row) => ({ key: row.key, hash: row.canonicalHash, version: Number(row.version), active: __contentRegistryInternals.bool(row.active) }))
  const statuses = (await __contentStatusInternals.statusRows(db))
    .filter((row) => row.origin === 'code')
    .map((row) => ({ key: row.key, hash: row.canonicalHash, version: Number(row.version), active: __contentStatusInternals.bool(row.active) }))
  return canonicalContentMigrationHash({ types, statuses })
}

export async function readContentCodeRegistryVersion(
  db: ContentDefinitionExecutor,
  actor: Actor,
  authorization: ContentDefinitionAuthorization,
): Promise<string> {
  await authorization.assert(db, actor, 'reconcileCode')
  return currentCodeRegistryVersion(db)
}

function validateCodeContentRoutes(current: readonly ContentTypeDefinition[], next: CodeContentRegistrySnapshot): void {
  const proposedKeys = new Set(next.types.map(type => type.key))
  try {
    compileContentRoutes([...current.filter(type => !proposedKeys.has(type.key)), ...next.types])
  } catch (error) {
    if (error instanceof ContentRouteError) {
      throw new ContentDefinitionError('strategy-conflict', 'code deployment conflicts with the prospective public routes')
    }
    throw error
  }
}

function normalizedCodeSnapshot(snapshot: CodeContentRegistrySnapshot): CodeContentRegistrySnapshot {
  const version = typeof snapshot.version === 'string' ? snapshot.version.trim() : ''
  if (!version || version.length > 256) throw new ContentDefinitionError('invalid-definition', 'code registry version must contain 1..256 characters', 'version')
  const typeKeys = new Set<string>()
  const statusKeys = new Set<string>()
  const types = snapshot.types.map((definition) => {
    const normalized = defineContentType(definition)
    if (typeKeys.has(normalized.key)) throw new ContentDefinitionError('definition-conflict', `duplicate code type ${normalized.key}`)
    typeKeys.add(normalized.key)
    return normalized
  })
  const statuses = snapshot.statuses.map((definition) => {
    const normalized = defineContentStatus(definition)
    if (statusKeys.has(normalized.key)) throw new ContentDefinitionError('definition-conflict', `duplicate code status ${normalized.key}`)
    statusKeys.add(normalized.key)
    return normalized
  })
  for (const definition of types) {
    for (const statusKey of definition.statusKeys ?? []) {
      if (!statusKeys.has(statusKey)) throw new ContentDefinitionError('invalid-definition', `code type ${definition.key} references missing status ${statusKey}`, 'statusKeys')
    }
  }
  return Object.freeze({ version, types: Object.freeze(types), statuses: Object.freeze(statuses) })
}

function resolvedTypeRow(row: Awaited<ReturnType<typeof __contentRegistryInternals.definitionRows>>[number]): ResolvedContentType {
  const definition = __contentRegistryInternals.parseDefinition(row.definition)
  return Object.freeze({
    ...definition,
    active: __contentRegistryInternals.bool(row.active),
    origin: row.origin === 'code' ? 'code' : 'db',
    version: Number(row.version),
    revision: Number(row.currentRevision),
    canonicalHash: row.canonicalHash,
    ...(row.shadowedDbVersion === null ? {} : { shadowedDbVersion: Number(row.shadowedDbVersion) }),
  })
}

function resolvedStatusRow(row: Awaited<ReturnType<typeof __contentStatusInternals.statusRows>>[number]): ResolvedContentStatus {
  const definition = __contentStatusInternals.parseStatus(row.definition)
  return Object.freeze({
    ...definition,
    active: __contentStatusInternals.bool(row.active),
    origin: row.origin === 'code' ? 'code' : 'db',
    version: Number(row.version),
    revision: Number(row.currentRevision),
    canonicalHash: row.canonicalHash,
    ...(row.shadowedDbVersion === null ? {} : { shadowedDbVersion: Number(row.shadowedDbVersion) }),
  })
}

function codeReassignmentIntent(
  typeStrategies: Readonly<Record<string, readonly ContentTypeChangeStrategy[]>>,
  statusStrategies: Readonly<Record<string, ContentStatusChangeStrategy>>,
) {
  const moves = Object.entries(typeStrategies).flatMap(([source, strategies]) => strategies.flatMap(strategy =>
    strategy.kind === 'reassignType' ? [{ source, target: strategy.targetTypeKey }] : []))
  if (!moves.length) return
  const [move] = moves
  if (!move || moves.length !== 1 || Object.keys(typeStrategies).length !== 1 || typeStrategies[move.source]?.length !== 1 ||
      Object.keys(statusStrategies).length !== 0 || move.target === move.source ||
      !/^[a-z][a-z0-9_-]{0,63}$/.test(move.source) || typeof move.target !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(move.target)) {
    throw new ContentDefinitionError('strategy-conflict', 'code reassignment requires one isolated type removal and a distinct destination')
  }
  return move
}

type CodeReassignmentOptions = { readonly reassignment?: ContentTypeReassignmentCompatibility }

async function planCodeTypeReassignment(
  db: ContentDefinitionExecutor, intent: ReturnType<typeof codeReassignmentIntent>,
  current: ResolvedContentType | undefined, changedKeys: readonly string[], opts: CodeReassignmentOptions,
) {
  if (!intent) return
  if (!current?.active || current.origin !== 'code' || changedKeys.length !== 1 || changedKeys[0] !== `type:${current.key}`) {
    throw new ContentDefinitionError('strategy-conflict', 'code reassignment requires an active code type removal and an unchanged destination')
  }
  return planTypeReassignment(db, current, intent.target, opts)
}

async function authorizeCodeReassignment(
  db: ContentDefinitionExecutor, actor: Actor, authorization: ContentDefinitionAuthorization,
  intent: ReturnType<typeof codeReassignmentIntent>, policyVersion: string,
) {
  if (!intent) return
  for (const key of [intent.source, intent.target]) {
    const current = await authorization.assert(db, actor, 'reconcileCode', key)
    if (current.policyVersion !== policyVersion) throw new ContentDefinitionError('authorization-drift', 'code reassignment authority differs by type')
  }
}

/** The types that a change of the code touches, also the ones that only have a status or entries in it. */
async function touchedCodeTypes(
  db: ContentDefinitionExecutor,
  typeRows: Parameters<typeof planCodeRegistryWrites>[0], statusRows: Parameters<typeof planCodeRegistryWrites>[1], next: CodeContentRegistrySnapshot,
): Promise<readonly string[]> {
  const { changedKeys } = await planCodeRegistryWrites(typeRows, statusRows, next)
  const changed = (kind: 'type' | 'status') => changedKeys.filter((key) => key.startsWith(`${kind}:`)).map((key) => key.slice(kind.length + 1))
  const keys = new Set(changed('type')), statuses = changed('status').filter((key) => statusRows.some((row) => row.key === key))
  if (statuses.length === 0) return [...keys].sort()
  for (const type of [...typeRows.map(resolvedTypeRow), ...next.types]) if (type.statusKeys?.some((key) => statuses.includes(key))) keys.add(type.key)
  const used = await readRows<{ type: string }>(db, sql`SELECT DISTINCT type FROM content_entries WHERE status IN (${sql.join(statuses.map((key) => sql`${key}`), sql`, `)})`)
  for (const { type } of used) keys.add(type)
  return [...keys].sort()
}

/** Whoever deploys needs the right for each type that changes, on PostgreSQL as on D1. */
async function authorizeCodeTypes(
  db: ContentDefinitionExecutor, actor: Actor, authorization: ContentDefinitionAuthorization, policyVersion: string, keys: readonly string[],
): Promise<void> {
  for (const key of keys) {
    const current = await authorization.assert(db, actor, 'reconcileCode', key)
    if (current.policyVersion !== policyVersion) throw new ContentDefinitionError('authorization-drift', 'reconciliation authority policy differs by scope')
  }
}

async function codeTypeImpact(
  db: ContentDefinitionExecutor,
  current: ResolvedContentType,
  next: ContentTypeDefinition | null,
  strategies: readonly ContentTypeChangeStrategy[] | undefined,
  policyVersion: string,
  reassignmentEvidence?: string,
): Promise<ContentDefinitionImpact> {
  const rows = await typeCorpus(db, current.key)
  const nextDefinition = next ?? normalizeContentTypeDefinition({ ...current, active: false })
  const impact = typeImpactCounts(current, nextDefinition, rows)
  if (next === null && rows.length > 0) impact.incompatibilities.push('deactivate-with-entries')
  const chosen = strategies ?? [{ kind: 'reject' } as const]
  validateStrategies(chosen)
  if (impact.incompatibilities.length > 0 && strategies === undefined) {
    throw new ContentDefinitionError('strategy-conflict', `code type ${current.key} requires explicit narrowing strategies`)
  }
  const evidence = await corpusEvidence(rows as unknown as readonly Record<string, unknown>[])
  const plan: StoredImpactPlan = {
    definitionKind: 'type',
    key: current.key,
    expectedVersion: current.version,
    policyVersion,
    corpusVersion: evidence.version,
    corpusHash: evidence.hash,
    affectedCounts: Object.freeze({ ...impact.counts }),
    incompatibilities: Object.freeze([...new Set(impact.incompatibilities)].sort()),
    request: asSchemaValue({ codeReconciliation: true, nextDefinition, remove: next === null, strategies: chosen,
      ...(reassignmentEvidence ? { reassignmentEvidence } : {}) }),
    strategyHash: await strategyHash(chosen),
  }
  const token = await storeImpact(db, plan)
  return Object.freeze({ token, definitionKey: current.key, expectedVersion: current.version, authorizationPolicyVersion: policyVersion, corpusVersion: evidence.version, corpusHash: evidence.hash, affectedCounts: plan.affectedCounts, incompatibilities: plan.incompatibilities })
}

async function codeStatusImpact(
  db: ContentDefinitionExecutor,
  current: ResolvedContentStatus,
  next: ContentStatusDefinition | null,
  strategy: ContentStatusChangeStrategy | undefined,
  policyVersion: string,
): Promise<ContentDefinitionImpact> {
  const rows = await statusCorpus(db, current.key)
  const chosen = strategy ?? { kind: 'reject' as const }
  if (rows.length > 0 && strategy === undefined) {
    throw new ContentDefinitionError('strategy-conflict', `code status ${current.key} requires an explicit mapping/reject strategy`)
  }
  const evidence = await corpusEvidence(rows as unknown as readonly Record<string, unknown>[])
  const incompatibilities = rows.length > 0 ? Object.freeze(['status-in-use']) : Object.freeze([] as string[])
  const plan: StoredImpactPlan = {
    definitionKind: 'status', key: current.key, expectedVersion: current.version, policyVersion,
    corpusVersion: evidence.version, corpusHash: evidence.hash, affectedCounts: Object.freeze({ entries: rows.length }), incompatibilities,
    request: asSchemaValue({ codeReconciliation: true, nextDefinition: next, remove: next === null, strategy: chosen }),
    strategyHash: await strategyHash(chosen),
  }
  const token = await storeImpact(db, plan)
  return Object.freeze({ token, definitionKey: current.key, expectedVersion: current.version, authorizationPolicyVersion: policyVersion, corpusVersion: evidence.version, corpusHash: evidence.hash, affectedCounts: plan.affectedCounts, incompatibilities })
}

export async function previewContentCodeReconciliation(
  db: ContentDefinitionExecutor,
  actor: Actor,
  input: {
    expectedCurrentVersion: string
    next: CodeContentRegistrySnapshot
    typeStrategies: Readonly<Record<string, readonly ContentTypeChangeStrategy[]>>
    statusStrategies: Readonly<Record<string, ContentStatusChangeStrategy>>
  },
  authorization: ContentDefinitionAuthorization,
  opts: CodeReassignmentOptions = {},
): Promise<ContentCodeReconciliationPlan> {
  const { policyVersion } = await authorization.assert(db, actor, 'reconcileCode')
  const move = codeReassignmentIntent(input.typeStrategies, input.statusStrategies)
  await authorizeCodeReassignment(db, actor, authorization, move, policyVersion)
  const currentVersion = await currentCodeRegistryVersion(db)
  if (input.expectedCurrentVersion !== currentVersion) throw new ContentDefinitionError('stale-definition', 'code registry version changed')
  const next = normalizedCodeSnapshot(input.next)
  const nextCanonicalHash = await canonicalContentMigrationHash(next)
  const currentTypeRows = await __contentRegistryInternals.definitionRows(db, 'type')
  const currentStatusRows = await __contentStatusInternals.statusRows(db)
  await authorizeCodeTypes(db, actor, authorization, policyVersion, await touchedCodeTypes(db, currentTypeRows, currentStatusRows, next))
  validateCodeContentRoutes(currentTypeRows.map(resolvedTypeRow), next)
  const nextTypes = new Map(next.types.map((definition) => [definition.key, definition]))
  const nextStatuses = new Map(next.statuses.map((definition) => [definition.key, definition]))
  if (move && nextTypes.has(move.source)) throw new ContentDefinitionError('strategy-conflict', 'code reassignment must remove the source type')
  const currentType = currentTypeRows.find(row => row.key === move?.source)
  const reassignment = move ? await planCodeTypeReassignment(db, move, currentType && resolvedTypeRow(currentType),
    (await planCodeRegistryWrites(currentTypeRows, currentStatusRows, next)).changedKeys, opts) : undefined
  const typeImpacts: ContentDefinitionImpact[] = []
  const statusImpacts: ContentDefinitionImpact[] = []

  for (const row of currentTypeRows) {
    const nextDefinition = nextTypes.get(row.key)
    const current = resolvedTypeRow(row)
    const nextHash = nextDefinition ? await canonicalContentMigrationHash(normalizeContentTypeDefinition(nextDefinition)) : undefined
    const needsImpact = (row.origin === 'code' && nextDefinition === undefined)
      || (nextDefinition !== undefined && (row.canonicalHash !== nextHash || row.origin !== 'code'))
    if (!needsImpact) continue
    typeImpacts.push(await codeTypeImpact(db, current, nextDefinition ?? null, input.typeStrategies[row.key], policyVersion, reassignment?.evidence))
  }

  for (const row of currentStatusRows) {
    const nextDefinition = nextStatuses.get(row.key)
    const current = resolvedStatusRow(row)
    const nextHash = nextDefinition ? await canonicalContentMigrationHash(normalizeContentStatusDefinition(nextDefinition)) : undefined
    const needsImpact = (row.origin === 'code' && nextDefinition === undefined)
      || (nextDefinition !== undefined && (row.canonicalHash !== nextHash || row.origin !== 'code'))
    if (!needsImpact) continue
    statusImpacts.push(await codeStatusImpact(db, current, nextDefinition ?? null, input.statusStrategies[row.key], policyVersion))
  }

  const stored: StoredCodeReconciliationPlan = Object.freeze({
    currentVersion,
    nextCanonicalHash,
    policyVersion,
    next,
    typeStrategies: Object.freeze({ ...input.typeStrategies }),
    statusStrategies: Object.freeze({ ...input.statusStrategies }),
    typeImpacts: Object.freeze(typeImpacts),
    statusImpacts: Object.freeze(statusImpacts),
  })
  const token = await canonicalContentMigrationHash(stored)
  const now = new Date().toISOString()
  const rows = await readRows<{ operationId: string }>(db, sql`SELECT operation_id AS "operationId" FROM content_lifecycle_journal WHERE operation_id = ${`code-impact:${token}`}`)
  if (rows.length === 0) {
    await db.execute(sql`INSERT INTO content_lifecycle_journal (id, operation_id, kind, state, payload, created_at, updated_at) VALUES (${crypto.randomUUID()}, ${`code-impact:${token}`}, 'code-registry-impact', 'prepared', ${JSON.stringify(stored)}, ${now}, ${now})`)
  }
  return Object.freeze({ token, fromVersion: currentVersion, nextCanonicalHash, typeImpacts: stored.typeImpacts, statusImpacts: stored.statusImpacts })
}

async function readCodePlan(db: ContentDefinitionExecutor, token: string): Promise<StoredCodeReconciliationPlan> {
  const rows = await readRows<{ payload: unknown }>(db, sql`SELECT payload FROM content_lifecycle_journal WHERE operation_id = ${`code-impact:${token}`} AND kind = 'code-registry-impact'`)
  if (!rows[0]) throw new ContentDefinitionError('stale-impact', 'code reconciliation token is unknown')
  const plan = parsePayload<StoredCodeReconciliationPlan>(rows[0].payload)
  if (await canonicalContentMigrationHash(plan) !== token) throw new ContentDefinitionError('stale-impact', 'code reconciliation token bytes do not match stored plan')
  return plan
}

async function verifyCodeImpact<Row extends Record<string, unknown>>(
  db: ContentDefinitionExecutor,
  impact: ContentDefinitionImpact,
  kind: 'type' | 'status',
  readCorpus: (db: ContentDefinitionExecutor, key: string) => Promise<readonly Row[]>,
): Promise<{ stored: StoredImpactPlan; rows: readonly Row[] }> {
  const stored = await readImpact(db, impact.token)
  if (stored.definitionKind !== kind || stored.key !== impact.definitionKey || stored.expectedVersion !== impact.expectedVersion) {
    throw new ContentDefinitionError('stale-impact', 'code impact identity changed')
  }
  if (kind === 'type') {
    const current = await resolveContentType(db, stored.key)
    if (current.version !== stored.expectedVersion || current.canonicalHash !== (await __contentRegistryInternals.definitionRows(db, 'type', stored.key))[0]?.canonicalHash) {
      throw new ContentDefinitionError('stale-impact', 'code type definition changed after preview')
    }
  } else {
    const current = await resolveContentStatus(db, stored.key)
    if (current.version !== stored.expectedVersion) throw new ContentDefinitionError('stale-impact', 'code status definition changed after preview')
  }
  const rows = await readCorpus(db, stored.key)
  const evidence = await corpusEvidence(rows)
  if (evidence.hash !== stored.corpusHash || evidence.version !== stored.corpusVersion) {
    throw new ContentDefinitionError('stale-impact', `code ${kind} corpus changed after preview`)
  }
  return { stored, rows }
}

function contentCodeStatusMappingCompatible(source: ContentStatusDefinition, target: ContentStatusDefinition): boolean {
  return source.published === target.published && source.publiclyQueryable === target.publiclyQueryable &&
    source.transitionInput === target.transitionInput && source.internal === target.internal &&
    source.excludeFromSearch === target.excludeFromSearch
}

export async function applyContentCodeReconciliation(
  db: ContentDefinitionExecutor,
  actor: Actor,
  input: {
    planToken: string
    operationId: string
    next: CodeContentRegistrySnapshot
    typeStrategies: Readonly<Record<string, readonly ContentTypeChangeStrategy[]>>
    statusStrategies: Readonly<Record<string, ContentStatusChangeStrategy>>
  },
  authorization: ContentDefinitionAuthorization,
  onChange: OnDefinitionChange | undefined,
  destructive?: ContentDestructiveDependencies,
  opts: CodeReassignmentOptions = {},
): Promise<CodeContentRegistrySnapshot> {
  const { policyVersion } = await authorization.assert(db, actor, 'reconcileCode')
  await lockContentDefinitions(db, 'type')
  await lockContentDefinitions(db, 'status')
  const plan = await readCodePlan(db, input.planToken)
  if (plan.policyVersion !== policyVersion) throw new ContentDefinitionError('authorization-drift', 'authorization policy changed after code preview')
  const next = normalizedCodeSnapshot(input.next)
  if (await canonicalContentMigrationHash(next) !== plan.nextCanonicalHash) throw new ContentDefinitionError('stale-impact', 'next code registry bytes differ from preview')
  if (await canonicalContentMigrationHash(input.typeStrategies) !== await canonicalContentMigrationHash(plan.typeStrategies)
    || await canonicalContentMigrationHash(input.statusStrategies) !== await canonicalContentMigrationHash(plan.statusStrategies)) {
    throw new ContentDefinitionError('stale-impact', 'code reconciliation strategies differ from preview')
  }
  const move = codeReassignmentIntent(input.typeStrategies, input.statusStrategies)
  await authorizeCodeReassignment(db, actor, authorization, move, policyVersion)
  await authorizeCodeTypes(db, actor, authorization, policyVersion, plan.typeImpacts.map(({ definitionKey }) => definitionKey))
  const scope = principalScope(actor)
  const requestHash = await canonicalContentMigrationHash({ planToken: input.planToken, nextCanonicalHash: plan.nextCanonicalHash, typeStrategies: input.typeStrategies, statusStrategies: input.statusStrategies })
  const replay = await readDefinitionReceipt(db, input.operationId)
  if (replay) {
    if (replay.requestHash !== requestHash || replay.principalScope !== scope) throw new ContentDefinitionError('operation-conflict', 'operation id was already used for different code bytes or scope')
    return Object.freeze(replay.result as unknown as CodeContentRegistrySnapshot)
  }
  if (await currentCodeRegistryVersion(db) !== plan.currentVersion) throw new ContentDefinitionError('stale-impact', 'code registry changed after preview')

  const currentTypeRows = await __contentRegistryInternals.definitionRows(db, 'type')
  const currentStatusRows = await __contentStatusInternals.statusRows(db)
  await authorizeCodeTypes(db, actor, authorization, policyVersion, await touchedCodeTypes(db, currentTypeRows, currentStatusRows, next))
  const { statements, changedKeys, statusTargets } = await planCodeRegistryWrites(currentTypeRows, currentStatusRows, next)
  if (move && next.types.some(type => type.key === move.source)) throw new ContentDefinitionError('strategy-conflict', 'code reassignment must remove the source type')
  const currentType = currentTypeRows.find(row => row.key === move?.source)
  const reassignment = await planCodeTypeReassignment(db, move, currentType && resolvedTypeRow(currentType), changedKeys, opts)
  const typeTargets = new Map<string, ContentTypeDefinition>(currentTypeRows.map(row => [row.key, resolvedTypeRow(row)]))
  for (const definition of next.types) typeTargets.set(definition.key, definition)
  const currentStatuses = new Map(currentStatusRows.map(row => [row.key, resolvedStatusRow(row)]))
  const changedStatusKeys = new Set(changedKeys)
  const mappings = new Map<string, { type: string; from: string; to: string; revision: number }>()
  const verifiedTargetKeys = new Set<string>()

  async function mapReviewedEntry(id: string, typeKey: string, from: string, to: string): Promise<void> {
    const previous = mappings.get(id)
    if (previous) {
      if (previous.to !== to) throw new ContentDefinitionError('strategy-conflict', 'type and status strategies map the same entry differently')
      return
    }
    const type = typeTargets.get(typeKey)
    const source = currentStatuses.get(from)
    const retained = currentStatuses.get(to)
    const target = statusTargets.get(to) ?? (retained?.origin === 'db' ? retained : undefined)
    if (!type || !source || !target?.active || from === to ||
        !contentCodeStatusMappingCompatible(source, target) || (type.statusKeys && !type.statusKeys.includes(to))) {
      throw new ContentDefinitionError('strategy-conflict', 'status mapping requires a compatible target allowed by the deployed type')
    }
    if (!changedStatusKeys.has(`status:${to}`) && !verifiedTargetKeys.has(to)) {
      const [version] = await readRows<{ canonicalHash: string; definition: unknown }>(db, sql`SELECT canonical_hash AS "canonicalHash", definition
        FROM content_definition_versions WHERE definition_kind = 'status' AND definition_key = ${to} AND revision = ${target.revision}`)
      if (version?.canonicalHash !== target.canonicalHash || !await matchesStoredDefinitionHash(version.definition, target.canonicalHash)) {
        throw new ContentDefinitionError('strategy-conflict', 'status mapping destination has no current immutable revision')
      }
      verifiedTargetKeys.add(to)
    }
    mappings.set(id, { type: typeKey, from, to, revision: target.revision })
  }

  const verifiedBackups: string[] = []
  const affectedCounts: Record<string, number> = {}
  const corpusHashes: string[] = []
  const verifiedTypeImpacts: Array<{ stored: StoredImpactPlan; strategies: readonly ContentTypeChangeStrategy[] }> = []

  // Verify the entire reconciliation plan before the first mutation. A type strategy can
  // legitimately change a status corpus (for example review -> draft); verifying status
  // impacts after that mutation would make a valid, already-bound plan invalidate itself.
  for (const impact of plan.typeImpacts) {
    const { stored, rows } = await verifyCodeImpact(db, impact, 'type', typeCorpus)
    if (move && (stored.key !== move.source || (stored.request as { reassignmentEvidence?: string }).reassignmentEvidence !== reassignment?.evidence)) {
      throw new ContentDefinitionError('stale-impact', 'code reassignment compatibility changed after preview')
    }
    const strategies = input.typeStrategies[stored.key] ?? [{ kind: 'reject' } as const]
    if (await strategyHash(strategies) !== stored.strategyHash) throw new ContentDefinitionError('stale-impact', `type strategies for ${stored.key} differ from preview`)
    if (strategies[0]?.kind === 'reject' && stored.incompatibilities.length > 0) throw new ContentDefinitionError('strategy-conflict', `code type ${stored.key} has unresolved incompatibilities`)
    for (const strategy of strategies) {
      if (strategy.kind !== 'mapStatus') continue
      for (const row of rows) {
        if (Object.hasOwn(strategy.mappings, row.status)) {
          await mapReviewedEntry(row.id, stored.key, row.status, strategy.mappings[row.status]!)
        }
      }
    }
    verifiedBackups.push(...await verifyBackups(db, stored, strategies, destructive))
    verifiedTypeImpacts.push({ stored, strategies })
    corpusHashes.push(stored.corpusHash)
    for (const [metric, count] of Object.entries(stored.affectedCounts)) affectedCounts[`type:${stored.key}:${metric}`] = count
  }

  for (const impact of plan.statusImpacts) {
    const { stored, rows } = await verifyCodeImpact(db, impact, 'status', statusCorpus)
    const strategy = input.statusStrategies[stored.key] ?? { kind: 'reject' as const }
    if (await strategyHash(strategy) !== stored.strategyHash) throw new ContentDefinitionError('stale-impact', `status strategy for ${stored.key} differs from preview`)
    if (rows.length && strategy.kind === 'reject') throw new ContentDefinitionError('strategy-conflict', `code status ${stored.key} is still referenced`)
    if (strategy.kind === 'map') {
      for (const row of rows) await mapReviewedEntry(row.id, row.type, stored.key, strategy.targetStatusKey)
    }
    corpusHashes.push(stored.corpusHash)
    for (const [metric, count] of Object.entries(stored.affectedCounts)) affectedCounts[`status:${stored.key}:${metric}`] = count
  }

  validateCodeContentRoutes(currentTypeRows.map(resolvedTypeRow), next)
  const coordinates = [...mappings]
  for (let index = 0; index < coordinates.length; index += 20) {
    const batch = coordinates.slice(index, index + 20)
    const values = sql.join(batch.map(([id, mapping]) => sql`(${id}, ${mapping.type}, ${mapping.from}, ${mapping.to}, ${mapping.revision})`), sql`, `)
    const written = await readRows(db, sql`WITH mappings (entry_id, type_key, source_status, target_status, target_revision) AS (VALUES ${values})
      UPDATE content_entries SET status = mappings.target_status, status_definition_revision = CAST(mappings.target_revision AS integer)
      FROM mappings WHERE CAST(content_entries.id AS text) = mappings.entry_id AND content_entries.type = mappings.type_key
      AND content_entries.status = mappings.source_status RETURNING id`)
    if (written.length !== batch.length) throw new ContentDefinitionError('stale-impact', 'code status mapping coordinates changed after preview')
  }
  for (const { stored, strategies } of verifiedTypeImpacts) {
    const otherStrategies = strategies.filter(strategy => strategy.kind !== 'mapStatus' && strategy.kind !== 'reassignType')
    for (const statement of await planTypeStrategyWrites(db, stored.key, otherStrategies, { codeTypes: next.types, codeStatuses: next.statuses })) {
      await db.execute(statement)
    }
  }
  if (reassignment) await db.execute(reassignment.statement)
  for (const statement of statements) await db.execute(statement)

  const result = next
  await writeDefinitionReceipt(db, { operationId: input.operationId, kind: 'definition:reconcile:code', payload: { requestHash, principalScope: scope, result: result as unknown as ContentSchemaValue } })
  const event: ContentDefinitionEvent = {
    id: crypto.randomUUID(), version: 1, kind: 'codeRegistryReconciled', operationId: input.operationId,
    userId: actor.userId, fromVersion: plan.currentVersion, toVersion: next.version,
    changedKeys: Object.freeze(changedKeys.sort()), strategiesHash: await canonicalContentMigrationHash({ typeStrategies: input.typeStrategies, statusStrategies: input.statusStrategies }),
    authorizationPolicyVersion: policyVersion, corpusHashes: Object.freeze([...new Set(corpusHashes)].sort()),
    affectedCounts: Object.freeze(affectedCounts), backupIds: Object.freeze([...new Set(verifiedBackups)].sort()),
  }
  await saveAlong(db, onChange?.(event))
  return result
}

async function planCodeRegistryWrites(
  currentTypeRows: Awaited<ReturnType<typeof __contentRegistryInternals.definitionRows>>,
  currentStatusRows: Awaited<ReturnType<typeof __contentStatusInternals.statusRows>>,
  next: CodeContentRegistrySnapshot,
) {
  const nextTypeMap = new Map(next.types.map((definition) => [definition.key, definition]))
  const nextStatusMap = new Map(next.statuses.map((definition) => [definition.key, definition]))
  const changedKeys: string[] = []
  const statements: SQL[] = []
  const statusTargets = new Map<string, ResolvedContentStatus>()

  for (const definition of next.types) {
    const normalized = normalizeContentTypeDefinition(definition)
    const hash = await canonicalContentMigrationHash(normalized)
    const existing = currentTypeRows.find((row) => row.key === normalized.key)
    const now = new Date().toISOString()
    if (!existing) {
      statements.push(sql`INSERT INTO content_type_definitions (key, origin, version, active, current_revision, canonical_hash, definition, created_at, updated_at) VALUES (${normalized.key}, 'code', 1, ${true}, 1, ${hash}, ${JSON.stringify(normalized)}, ${now}, ${now})`)
      statements.push(definitionVersionInsert({ kind: 'type', key: normalized.key, revision: 1, canonicalHash: hash, definition: normalized as unknown as ContentSchemaValue, origin: 'code' }))
      changedKeys.push(`type:${normalized.key}`)
    } else if (existing.canonicalHash !== hash || existing.origin !== 'code' || !__contentRegistryInternals.bool(existing.active)) {
      const version = Number(existing.version) + 1
      const revision = Number(existing.currentRevision) + 1
      statements.push(sql`UPDATE content_type_definitions SET origin = 'code', version = ${version}, active = ${true}, current_revision = ${revision}, canonical_hash = ${hash}, definition = ${JSON.stringify(normalized)}, shadowed_db_version = ${existing.origin === 'db' ? Number(existing.version) : existing.shadowedDbVersion}, updated_at = ${now} WHERE key = ${normalized.key}`)
      statements.push(definitionVersionInsert({ kind: 'type', key: normalized.key, revision, canonicalHash: hash, definition: normalized as unknown as ContentSchemaValue, origin: 'code' }))
      changedKeys.push(`type:${normalized.key}`)
    }
  }
  for (const existing of currentTypeRows.filter((row) => row.origin === 'code' && !nextTypeMap.has(row.key) && __contentRegistryInternals.bool(row.active))) {
    const current = resolvedTypeRow(existing)
    const inactive = normalizeContentTypeDefinition({ ...current, active: false })
    const version = current.version + 1
    const revision = current.revision + 1
    const hash = await canonicalContentMigrationHash(inactive)
    const now = new Date().toISOString()
    statements.push(sql`UPDATE content_type_definitions SET version = ${version}, active = ${false}, current_revision = ${revision}, canonical_hash = ${hash}, definition = ${JSON.stringify(inactive)}, updated_at = ${now} WHERE key = ${existing.key}`)
    statements.push(definitionVersionInsert({ kind: 'type', key: existing.key, revision, canonicalHash: hash, definition: inactive as unknown as ContentSchemaValue, origin: 'code' }))
    changedKeys.push(`type:${existing.key}`)
  }

  for (const definition of next.statuses) {
    const normalized = normalizeContentStatusDefinition(definition)
    const hash = await canonicalContentMigrationHash(normalized)
    const existing = currentStatusRows.find((row) => row.key === normalized.key)
    const now = new Date().toISOString()
    const changed = !existing || existing.canonicalHash !== hash || existing.origin !== 'code' || !__contentStatusInternals.bool(existing.active)
    statusTargets.set(normalized.key, Object.freeze({
      ...normalized, active: true, origin: 'code',
      version: existing ? Number(existing.version) + Number(changed) : 1,
      revision: existing ? Number(existing.currentRevision) + Number(changed) : 1,
      canonicalHash: hash,
    }))
    if (!existing) {
      statements.push(sql`INSERT INTO content_status_definitions (key, origin, version, active, current_revision, canonical_hash, definition, created_at, updated_at) VALUES (${normalized.key}, 'code', 1, ${true}, 1, ${hash}, ${JSON.stringify(normalized)}, ${now}, ${now})`)
      statements.push(definitionVersionInsert({ kind: 'status', key: normalized.key, revision: 1, canonicalHash: hash, definition: normalized as unknown as ContentSchemaValue, origin: 'code' }))
      changedKeys.push(`status:${normalized.key}`)
    } else if (existing.canonicalHash !== hash || existing.origin !== 'code' || !__contentStatusInternals.bool(existing.active)) {
      const version = Number(existing.version) + 1
      const revision = Number(existing.currentRevision) + 1
      statements.push(sql`UPDATE content_status_definitions SET origin = 'code', version = ${version}, active = ${true}, current_revision = ${revision}, canonical_hash = ${hash}, definition = ${JSON.stringify(normalized)}, shadowed_db_version = ${existing.origin === 'db' ? Number(existing.version) : existing.shadowedDbVersion}, updated_at = ${now} WHERE key = ${normalized.key}`)
      statements.push(definitionVersionInsert({ kind: 'status', key: normalized.key, revision, canonicalHash: hash, definition: normalized as unknown as ContentSchemaValue, origin: 'code' }))
      changedKeys.push(`status:${normalized.key}`)
    }
  }
  for (const existing of currentStatusRows.filter((row) => row.origin === 'code' && !nextStatusMap.has(row.key) && __contentStatusInternals.bool(row.active))) {
    const current = resolvedStatusRow(existing)
    const version = current.version + 1
    const revision = current.revision + 1
    const nextDefinition = normalizeContentStatusDefinition(current)
    const hash = await canonicalContentMigrationHash(nextDefinition)
    const now = new Date().toISOString()
    statements.push(sql`UPDATE content_status_definitions SET version = ${version}, active = ${false}, current_revision = ${revision}, canonical_hash = ${hash}, definition = ${JSON.stringify(nextDefinition)}, updated_at = ${now} WHERE key = ${existing.key}`)
    statements.push(definitionVersionInsert({ kind: 'status', key: existing.key, revision, canonicalHash: hash, definition: nextDefinition as unknown as ContentSchemaValue, origin: 'code' }))
    changedKeys.push(`status:${existing.key}`)
  }

  for (const kind of ['type', 'status'] as const) if (changedKeys.some((key) => key.startsWith(`${kind}:`))) statements.push(followDefinition(kind))
  return { statements, changedKeys, statusTargets }
}

export const __contentCodeReconciliationInternals = /* @__PURE__ */ Object.freeze({
  normalizedCodeSnapshot, resolvedTypeRow, resolvedStatusRow, typeImpactEvidence, statusCorpus,
  corpusEvidence, validateStrategies, typeStrategyCoverage, verifyBackups, planTypeStrategyWrites,
  planCodeRegistryWrites, matchesStoredDefinitionHash, validateCodeContentRoutes, contentCodeStatusMappingCompatible,
  codeReassignmentIntent, planCodeTypeReassignment,
})

export interface ContentBackupEntrySnapshot {
  readonly id: string
  readonly excerpt?: string
  readonly featuredMedia?: ContentSchemaValue | null
  readonly parentId?: string | null
  readonly menuOrder?: number
  readonly templateKey?: string | null
  readonly format?: string | null
}

export interface ContentBackupTypeDefinitionSnapshot {
  readonly key: string
  readonly definition: ContentTypeDefinition
}

export interface ContentBackupStatusDefinitionSnapshot {
  readonly key: string
  readonly definition: ContentStatusDefinition
  readonly active: boolean
}

export interface ContentBackupPayload {
  readonly version: 1
  readonly typeDefinitions?: readonly ContentBackupTypeDefinitionSnapshot[]
  readonly statusDefinitions?: readonly ContentBackupStatusDefinitionSnapshot[]
  readonly entries?: readonly ContentBackupEntrySnapshot[]
}

function own(record: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(record, key)
}

function parseBackupPayload(value: ContentSchemaValue): ContentBackupPayload {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ContentDefinitionError('backup-mismatch', 'backup payload must be an object')
  }
  const record = value as Record<string, unknown>
  if (record.version !== 1) throw new ContentDefinitionError('backup-mismatch', 'backup payload version must be 1')
  for (const section of ['entries', 'typeDefinitions', 'statusDefinitions'] as const) {
    if (record[section] !== undefined && !Array.isArray(record[section])) {
      throw new ContentDefinitionError('backup-mismatch', `${section} must be an array`)
    }
  }
  const payload = record as unknown as ContentBackupPayload
  const entryIds = new Set<string>()
  for (const entry of payload.entries ?? []) {
    if (typeof entry !== 'object' || entry === null || typeof entry.id !== 'string' || entry.id.length === 0) {
      throw new ContentDefinitionError('backup-mismatch', 'backup entry snapshots require a non-empty id')
    }
    if (entryIds.has(entry.id)) throw new ContentDefinitionError('backup-mismatch', `duplicate backup entry ${entry.id}`)
    entryIds.add(entry.id)
    if (own(entry, 'excerpt') && typeof entry.excerpt !== 'string') throw new ContentDefinitionError('backup-mismatch', `entry ${entry.id} excerpt must be a string`)
    if (own(entry, 'parentId') && entry.parentId !== null && typeof entry.parentId !== 'string') throw new ContentDefinitionError('backup-mismatch', `entry ${entry.id} parentId must be string|null`)
    if (own(entry, 'menuOrder') && !Number.isSafeInteger(entry.menuOrder)) throw new ContentDefinitionError('backup-mismatch', `entry ${entry.id} menuOrder must be a safe integer`)
    if (own(entry, 'templateKey') && entry.templateKey !== null && typeof entry.templateKey !== 'string') throw new ContentDefinitionError('backup-mismatch', `entry ${entry.id} templateKey must be string|null`)
    if (own(entry, 'format') && entry.format !== null && typeof entry.format !== 'string') throw new ContentDefinitionError('backup-mismatch', `entry ${entry.id} format must be string|null`)
    if (!['excerpt', 'featuredMedia', 'parentId', 'menuOrder', 'templateKey', 'format'].some((key) => own(entry, key))) {
      throw new ContentDefinitionError('backup-mismatch', `entry ${entry.id} snapshot contains no restorable fields`)
    }
  }
  const typeKeys = new Set<string>()
  for (const item of payload.typeDefinitions ?? []) {
    if (typeof item !== 'object' || item === null || typeof item.key !== 'string') throw new ContentDefinitionError('backup-mismatch', 'type definition snapshot is malformed')
    if (typeKeys.has(item.key)) throw new ContentDefinitionError('backup-mismatch', `duplicate type definition ${item.key}`)
    typeKeys.add(item.key)
    if (normalizeContentTypeDefinition(item.definition).key !== item.key) throw new ContentDefinitionError('backup-mismatch', `type definition key mismatch for ${item.key}`)
  }
  const statusKeys = new Set<string>()
  for (const item of payload.statusDefinitions ?? []) {
    if (typeof item !== 'object' || item === null || typeof item.key !== 'string' || typeof item.active !== 'boolean') throw new ContentDefinitionError('backup-mismatch', 'status definition snapshot is malformed')
    if (statusKeys.has(item.key)) throw new ContentDefinitionError('backup-mismatch', `duplicate status definition ${item.key}`)
    statusKeys.add(item.key)
    if (normalizeContentStatusDefinition(item.definition).key !== item.key) throw new ContentDefinitionError('backup-mismatch', `status definition key mismatch for ${item.key}`)
  }
  return Object.freeze({
    version: 1,
    ...(payload.entries ? { entries: Object.freeze([...payload.entries]) } : {}),
    ...(payload.typeDefinitions ? { typeDefinitions: Object.freeze([...payload.typeDefinitions]) } : {}),
    ...(payload.statusDefinitions ? { statusDefinitions: Object.freeze([...payload.statusDefinitions]) } : {}),
  })
}

function normalizeJsonColumn(value: unknown): ContentSchemaValue | null {
  if (value === null) return null
  if (typeof value === 'string') {
    try { return JSON.parse(value) as ContentSchemaValue } catch { return value }
  }
  return value as ContentSchemaValue
}

type RestoreEvidenceOptions = {
  codeTypes?: readonly CodeContentType[]
  codeStatuses?: readonly CodeContentStatus[]
  compactEntries?: boolean
  lockParentRows?: boolean
}

type RestoreEntryRow = Record<string, unknown> & { id: string; type: string }

async function readRestoreEntries(db: ContentDefinitionExecutor, payload: ContentBackupPayload, compact: boolean) {
  const entries = payload.entries ?? []
  const selection = sql`SELECT id, type, excerpt, featured_media AS "featuredMedia", parent_id AS "parentId",
    menu_order AS "menuOrder", template_key AS "templateKey", format FROM content_entries`
  const rows: RestoreEntryRow[] = []
  if (compact && entries.length > 0) {
    const ids = JSON.stringify(entries.map(entry => entry.id))
    rows.push(...await readRows<RestoreEntryRow>(db, sql`${selection}
      WHERE id IN (SELECT value FROM json_each(${ids}))`))
  } else {
    for (const entry of entries) rows.push(...await readRows<RestoreEntryRow>(db, sql`${selection} WHERE id = ${entry.id}`))
  }
  const byId = new Map(rows.map(row => [row.id, row]))
  if (byId.size !== entries.length || entries.some(entry => !byId.has(entry.id))) {
    throw new ContentDefinitionError('backup-mismatch', 'a restore destination entry is unavailable')
  }
  return byId
}

type RestoreAncestor = Record<string, unknown> & {
  id: string
  type: string
  parentId: string | null
  deletedAt: string | Date | null
}

async function readRestoreAncestors(
  db: ContentDefinitionExecutor,
  roots: SQL,
  lockRows = false,
): Promise<readonly RestoreAncestor[]> {
  return readRows<RestoreAncestor>(db, sql`
    WITH RECURSIVE ancestors(id) AS (
      SELECT id FROM content_entries WHERE id IN (${roots})
      UNION
      SELECT entry.parent_id FROM content_entries entry JOIN ancestors ON ancestors.id = entry.id
      WHERE entry.parent_id IS NOT NULL
    )
    SELECT entry.id, entry.type, entry.parent_id AS "parentId", entry.deleted_at AS "deletedAt"
    FROM content_entries entry JOIN ancestors ON ancestors.id = entry.id
    ORDER BY entry.id ${lockRows ? sql`FOR NO KEY UPDATE OF entry` : sql.empty()}`)
}

async function captureRestoreAncestry(
  db: ContentDefinitionExecutor,
  payload: ContentBackupPayload,
  entryRows: ReadonlyMap<string, RestoreEntryRow>,
  opts: RestoreEvidenceOptions,
): Promise<readonly ContentSchemaValue[]> {
  const parentEdits = new Map((payload.entries ?? []).filter(entry => own(entry, 'parentId'))
    .map(entry => [entry.id, entry.parentId ?? null]))
  const parentIds = [...parentEdits.values()].filter((id): id is string => id !== null)
  if (parentIds.length === 0) return []
  if (opts.lockParentRows) assertActiveContentTransaction(db as ContentTransaction)
  const roots = [...new Set(opts.lockParentRows ? [...parentEdits.keys(), ...parentIds] : parentIds)].sort()

  const ancestors = new Map<string, RestoreAncestor>()
  if (opts.lockParentRows) {
    const ids = sql`SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(roots)}::jsonb)`
    for (const row of await readRestoreAncestors(db, ids, true)) ancestors.set(row.id, row)
  } else if (opts.compactEntries) {
    for (const row of await readRestoreAncestors(db, sql`SELECT value FROM json_each(${JSON.stringify(roots)})`)) {
      ancestors.set(row.id, row)
    }
  } else {
    const bindLimit = 100
    for (let offset = 0; offset < roots.length; offset += bindLimit) {
      const ids = sql.join(roots.slice(offset, offset + bindLimit).map(id => sql`${id}`), sql`, `)
      for (const row of await readRestoreAncestors(db, ids)) ancestors.set(row.id, row)
    }
  }

  if (opts.lockParentRows) {
    for (const id of parentEdits.keys()) {
      const observed = entryRows.get(id)!
      const locked = ancestors.get(id)
      if (!locked || locked.type !== observed.type || locked.parentId !== observed.parentId) {
        throw new ContentDefinitionError('stale-impact', 'a restore destination changed while locking its hierarchy')
      }
    }
  }

  const hierarchical = new Map((payload.typeDefinitions ?? []).map(({ key, definition }) => [key, definition.hierarchical]))
  const evidence = new Map<string, ContentSchemaValue>()
  for (const [entryId, restoredParent] of parentEdits) {
    if (restoredParent === null) continue
    const { type } = entryRows.get(entryId)!
    if (!hierarchical.has(type)) {
      const current = await resolveContentType(db, type, { codeTypes: opts.codeTypes })
      hierarchical.set(type, current.hierarchical)
    }
    if (!hierarchical.get(type)) throw new ContentDefinitionError('backup-mismatch', 'a flat content type cannot restore parent links')
    const seen = new Set([entryId])
    let parentId: string | null = restoredParent
    for (let depth = 0; parentId !== null; depth++) {
      if (depth > CONTENT_HIERARCHY_MAX_DEPTH || seen.has(parentId)) {
        throw new ContentDefinitionError('backup-mismatch', 'the restored content hierarchy is cyclic or too deep')
      }
      const ancestor = ancestors.get(parentId)
      if (!ancestor || ancestor.deletedAt !== null || ancestor.type !== type) {
        throw new ContentDefinitionError('backup-mismatch', 'a live ancestor in the restored content type is unavailable')
      }
      seen.add(parentId)
      evidence.set(parentId, { id: ancestor.id, type: ancestor.type, parentId: ancestor.parentId })
      const plannedParent = parentEdits.get(parentId)
      parentId = plannedParent === undefined ? ancestor.parentId : plannedParent
    }
  }
  return [...evidence].sort(([left], [right]) => left.localeCompare(right)).map(([, row]) => row)
}

async function captureContentBackupDestination(
  db: ContentDefinitionExecutor,
  payload: ContentBackupPayload,
  entryRows: ReadonlyMap<string, RestoreEntryRow>,
  opts: RestoreEvidenceOptions,
) {
  const entries: ContentSchemaValue[] = []
  for (const entry of [...(payload.entries ?? [])].sort((a, b) => a.id.localeCompare(b.id))) {
    const row = entryRows.get(entry.id)!
    const state: Record<string, ContentSchemaValue> = { id: entry.id }
    if (own(entry, 'excerpt')) state.excerpt = String(row.excerpt)
    if (own(entry, 'featuredMedia')) state.featuredMedia = normalizeJsonColumn(row.featuredMedia)
    if (own(entry, 'parentId')) state.parentId = row.parentId === null ? null : String(row.parentId)
    if (own(entry, 'menuOrder')) state.menuOrder = Number(row.menuOrder)
    if (own(entry, 'templateKey')) state.templateKey = row.templateKey === null ? null : String(row.templateKey)
    if (own(entry, 'format')) state.format = row.format === null ? null : String(row.format)
    entries.push(state)
  }

  const types: ContentSchemaValue[] = []
  const typeCurrents = new Map<string, { current: ResolvedContentType; referenceCount: number }>()
  for (const item of [...(payload.typeDefinitions ?? [])].sort((a, b) => a.key.localeCompare(b.key))) {
    const current = await resolveContentType(db, item.key, { codeTypes: opts.codeTypes })
    const refs = await readRows<{ id: string; revision: number | string }>(db, sql`SELECT id, type_definition_revision AS revision FROM content_entries WHERE type = ${item.key} ORDER BY id`)
    typeCurrents.set(item.key, { current, referenceCount: refs.length })
    types.push({ key: item.key, origin: current.origin, version: current.version, revision: current.revision, active: current.active, canonicalHash: current.canonicalHash, references: refs.map((row) => ({ id: row.id, revision: Number(row.revision) })) })
  }

  const statuses: ContentSchemaValue[] = []
  const statusCurrents = new Map<string, { current: ResolvedContentStatus; referenceCount: number }>()
  for (const item of [...(payload.statusDefinitions ?? [])].sort((a, b) => a.key.localeCompare(b.key))) {
    const current = await resolveContentStatus(db, item.key, { codeStatuses: opts.codeStatuses })
    const refs = await readRows<{ id: string; revision: number | string }>(db, sql`SELECT id, status_definition_revision AS revision FROM content_entries WHERE status = ${item.key} ORDER BY id`)
    statusCurrents.set(item.key, { current, referenceCount: refs.length })
    statuses.push({ key: item.key, origin: current.origin, version: current.version, revision: current.revision, active: current.active, canonicalHash: current.canonicalHash, references: refs.map((row) => ({ id: row.id, revision: Number(row.revision) })) })
  }
  const ancestry = await captureRestoreAncestry(db, payload, entryRows, opts)
  const state: ContentSchemaValue = {
    version: 1, entries, typeDefinitions: types, statusDefinitions: statuses,
    ...(ancestry.length > 0 ? { ancestry } : {}),
  }
  return { state, typeCurrents, statusCurrents }
}

export async function contentBackupDestinationHash(db: ContentDefinitionExecutor, payload: ContentBackupPayload): Promise<string> {
  const entryRows = await readRestoreEntries(db, payload, false)
  const { state } = await captureContentBackupDestination(db, payload, entryRows, {})
  return canonicalContentMigrationHash(state)
}

function manifestsMatch(left: ContentBackupManifest, right: ContentBackupManifest): boolean {
  return left.id === right.id
    && left.scopeHash === right.scopeHash
    && left.corpusVersion === right.corpusVersion
    && left.corpusHash === right.corpusHash
    && left.byteCount === right.byteCount
    && left.immutable === true
    && right.immutable === true
}

export interface ContentBackupRestoreInput {
  manifest: ContentBackupManifest
  destinationCorpusHash: string
  operationId: string
}

export interface ContentBackupRestorePreview {
  readonly manifest: ContentBackupManifest
  readonly destinationCorpusHash: string
}

function assertRestoreManifest(manifest: ContentBackupManifest): void {
  if (!manifest || manifest.immutable !== true || !Number.isSafeInteger(manifest.byteCount) || manifest.byteCount < 0 ||
      [manifest.id, manifest.scopeHash, manifest.corpusHash, manifest.corpusVersion]
        .some(value => typeof value !== 'string' || !value || value.length > 256) ||
      !manifest.itemCounts || typeof manifest.itemCounts !== 'object' || Array.isArray(manifest.itemCounts) ||
      Object.values(manifest.itemCounts).some(count => !Number.isSafeInteger(count) || count < 0)) {
    throw new ContentDefinitionError('backup-mismatch', 'restore requires a valid immutable backup manifest')
  }
}

async function readContentRestoreSnapshot(
  db: ContentDefinitionExecutor,
  manifest: ContentBackupManifest,
  backups: ContentBackupStore,
) {
  assertRestoreManifest(manifest)
  const verified = await backups.verify(db, manifest.id, manifest.scopeHash, manifest.corpusVersion, manifest.corpusHash, manifest.itemCounts)
  if (!verified || !manifestsMatch(verified, manifest) || !matchesBackupCounts(verified.itemCounts, manifest.itemCounts)) {
    throw new ContentDefinitionError('backup-mismatch', 'restore manifest verification changed identity')
  }
  const snapshot = await backups.read(db, verified)
  if (!snapshot?.manifest || !manifestsMatch(snapshot.manifest, verified) || !matchesBackupCounts(snapshot.manifest.itemCounts, verified.itemCounts)) {
    throw new ContentDefinitionError('backup-mismatch', 'backup store returned a different snapshot identity')
  }
  return { manifest: verified, payload: parseBackupPayload(snapshot.payload) }
}

async function restoreTypeScope(
  db: ContentDefinitionExecutor,
  payload: ContentBackupPayload,
  entryRows: ReadonlyMap<string, RestoreEntryRow>,
) {
  const affectedTypeKeys = new Set((payload.typeDefinitions ?? []).map((item) => item.key))
  for (const entry of entryRows.values()) affectedTypeKeys.add(entry.type)
  for (const item of payload.statusDefinitions ?? []) {
    const rows = await readRows<{ type: string }>(db, sql`SELECT DISTINCT type FROM content_entries WHERE status = ${item.key} ORDER BY type`)
    for (const row of rows) affectedTypeKeys.add(row.type)
  }
  return [...affectedTypeKeys].sort()
}

async function authorizeRestoreScope(
  db: ContentDefinitionExecutor,
  actor: Actor,
  typeKeys: readonly string[],
  authorization: ContentDefinitionAuthorization,
  policyVersion: string,
): Promise<void> {
  for (const key of typeKeys) {
    const assertion = await authorization.assert(db, actor, 'restoreBackup', key)
    if (assertion.policyVersion !== policyVersion) throw new ContentDefinitionError('authorization-drift', 'authorization policy changed while authorizing restore scope')
  }
}

async function readAuthorizedRestoreDestination(
  db: ContentDefinitionExecutor,
  actor: Actor,
  manifest: ContentBackupManifest,
  authorization: ContentDefinitionAuthorization,
  policyVersion: string,
  deps: ContentDestructiveDependencies,
  opts: RestoreEvidenceOptions,
) {
  const snapshot = await readContentRestoreSnapshot(db, manifest, deps.backups)
  const entryRows = await readRestoreEntries(db, snapshot.payload, opts.compactEntries === true)
  const typeKeys = await restoreTypeScope(db, snapshot.payload, entryRows)
  await authorizeRestoreScope(db, actor, typeKeys, authorization, policyVersion)
  const destination = await captureContentBackupDestination(db, snapshot.payload, entryRows, opts)
  for (const { current } of [...destination.typeCurrents.values(), ...destination.statusCurrents.values()]) {
    if (current.origin !== 'db') throw new ContentDefinitionError('code-definition-owned', 'cannot restore a deploy-owned definition')
  }
  const destinationCorpusHash = await canonicalContentMigrationHash(destination.state)
  return { ...snapshot, ...destination, destinationCorpusHash, typeKeys }
}

async function planPreviewContentRestore(
  db: ContentDefinitionExecutor,
  actor: Actor,
  manifest: ContentBackupManifest,
  authorization: ContentDefinitionAuthorization,
  deps: ContentDestructiveDependencies,
  opts: RestoreEvidenceOptions,
): Promise<ContentBackupRestorePreview> {
  const { policyVersion } = await authorization.assert(db, actor, 'restoreBackup')
  const destination = await readAuthorizedRestoreDestination(db, actor, manifest, authorization, policyVersion, deps, opts)
  return Object.freeze({ manifest: destination.manifest, destinationCorpusHash: destination.destinationCorpusHash })
}

interface RestoreWrite { statement: SQL; affectedRows?: number }
type ContentRestorePlan = {
  result: ContentBackupRestoreResult
  mutation?: { writes: readonly RestoreWrite[]; event: ContentDefinitionEvent }
}

const restoreColumns = {
  excerpt: 'excerpt', featuredMedia: 'featured_media', parentId: 'parent_id',
  menuOrder: 'menu_order', templateKey: 'template_key', format: 'format',
} as const
type RestoreColumn = keyof typeof restoreColumns
const restoreProperties = Object.keys(restoreColumns) as RestoreColumn[]

function nativeRestoreEntryWrites(entries: readonly ContentBackupEntrySnapshot[], now: string): RestoreWrite[] {
  const groups = new Map<string, { fields: readonly RestoreColumn[]; entries: Record<string, ContentSchemaValue>[] }>()
  for (const entry of entries) {
    const fields = restoreProperties.filter(field => own(entry, field))
    const mask = fields.join(',')
    let group = groups.get(mask)
    if (!group) {
      group = { fields, entries: [] }
      groups.set(mask, group)
    }
    const value: Record<string, ContentSchemaValue> = { id: entry.id }
    for (const field of fields) value[field] = entry[field] as ContentSchemaValue
    group.entries.push(value)
  }
  return [...groups.values()].map(group => {
    const assignments = group.fields.map(field => {
      const column = sql.identifier(restoreColumns[field])
      const path = `$.${field}`
      return field === 'featuredMedia'
        ? sql`${column} = CASE WHEN json_type(source.value, ${path}) = 'null' THEN NULL ELSE source.value -> ${path} END`
        : sql`${column} = json_extract(source.value, ${path})`
    })
    return {
      statement: sql`UPDATE content_entries AS entry SET ${sql.join(assignments, sql`, `)}, updated_at = ${now}
        FROM json_each(${JSON.stringify(group.entries)}) AS source WHERE entry.id = json_extract(source.value, '$.id')`,
      affectedRows: group.entries.length,
    }
  })
}

function callbackRestoreEntryWrites(entries: readonly ContentBackupEntrySnapshot[], now: string): RestoreWrite[] {
  return entries.map(entry => {
    const assignments: SQL[] = []
    if (own(entry, 'excerpt')) assignments.push(sql`excerpt = ${entry.excerpt}`)
    if (own(entry, 'featuredMedia')) assignments.push(sql`featured_media = ${entry.featuredMedia === null ? null : JSON.stringify(entry.featuredMedia)}`)
    if (own(entry, 'parentId')) assignments.push(sql`parent_id = ${entry.parentId ?? null}`)
    if (own(entry, 'menuOrder')) assignments.push(sql`menu_order = ${entry.menuOrder}`)
    if (own(entry, 'templateKey')) assignments.push(sql`template_key = ${entry.templateKey ?? null}`)
    if (own(entry, 'format')) assignments.push(sql`format = ${entry.format ?? null}`)
    return { statement: sql`UPDATE content_entries SET ${sql.join(assignments, sql`, `)}, updated_at = ${now} WHERE id = ${entry.id} RETURNING id`, affectedRows: 1 }
  })
}

const contentRestoreKind = 'definition:restore'
type RestoreReceipt = Awaited<ReturnType<typeof readDefinitionReceipt>> & {
  restoreAuthority?: { policyVersion: string; typeKeys: readonly string[] }
}

async function planRestoreContentBackup(
  db: ContentDefinitionExecutor,
  actor: Actor,
  input: ContentBackupRestoreInput,
  authorization: ContentDefinitionAuthorization,
  deps: ContentDestructiveDependencies,
  opts: RestoreEvidenceOptions,
): Promise<ContentRestorePlan> {
  const { policyVersion } = await authorization.assert(db, actor, 'restoreBackup')
  assertRestoreManifest(input.manifest)
  const scope = principalScope(actor)
  const requestHash = await canonicalContentMigrationHash({ manifestId: input.manifest.id, destinationCorpusHash: input.destinationCorpusHash })
  const replay = await readDefinitionReceipt(db, input.operationId, contentRestoreKind)
  if (replay) {
    if (replay.requestHash !== requestHash || replay.principalScope !== scope) {
      throw new ContentDefinitionError('operation-conflict', 'restore operation id was reused with different identity')
    }
    const saved = (replay as RestoreReceipt).restoreAuthority
    if (saved) {
      if (saved.policyVersion !== policyVersion || !Array.isArray(saved.typeKeys) || saved.typeKeys.some(key => typeof key !== 'string' || !key)) {
        throw new ContentDefinitionError('authorization-drift', 'restore receipt authority is unavailable')
      }
      await authorizeRestoreScope(db, actor, saved.typeKeys, authorization, policyVersion)
    } else if (opts.compactEntries) {
      const snapshot = await readContentRestoreSnapshot(db, input.manifest, deps.backups)
      const entryRows = await readRestoreEntries(db, snapshot.payload, true)
      const typeKeys = await restoreTypeScope(db, snapshot.payload, entryRows)
      await authorizeRestoreScope(db, actor, typeKeys, authorization, policyVersion)
    }
    return { result: Object.freeze(replay.result as unknown as ContentBackupRestoreResult) }
  }

  const destination = await readAuthorizedRestoreDestination(db, actor, input.manifest, authorization, policyVersion, deps, opts)
  if (destination.destinationCorpusHash !== input.destinationCorpusHash) {
    throw new ContentDefinitionError('stale-impact', 'restore destination corpus changed')
  }
  const { payload, typeCurrents, statusCurrents } = destination
  const restoredCounts: Record<string, number> = {}
  const now = new Date().toISOString()
  const entries = payload.entries ?? []
  const writes = opts.compactEntries ? nativeRestoreEntryWrites(entries, now) : callbackRestoreEntryWrites(entries, now)
  if (entries.length > 0) restoredCounts.entries = entries.length

  for (const item of payload.typeDefinitions ?? []) {
    const { current, referenceCount } = typeCurrents.get(item.key)!
    const next = normalizeContentTypeDefinition(item.definition)
    const revision = current.revision + 1
    const version = current.version + 1
    const hash = await canonicalContentMigrationHash(next)
    writes.push(
      { statement: sql`${definitionVersionInsert({ kind: 'type', key: item.key, revision, canonicalHash: hash, definition: next as unknown as ContentSchemaValue, origin: 'db' })} RETURNING definition_key`, affectedRows: 1 },
      { statement: sql`UPDATE content_type_definitions SET version = ${version}, current_revision = ${revision}, active = ${next.active}, canonical_hash = ${hash}, definition = ${JSON.stringify(next)}, updated_at = ${now} WHERE key = ${item.key} AND version = ${current.version} RETURNING key`, affectedRows: 1 },
      { statement: sql`UPDATE content_entries SET type_definition_revision = ${revision} WHERE type = ${item.key}`, affectedRows: opts.compactEntries ? referenceCount : undefined },
    )
  }
  if ((payload.typeDefinitions ?? []).length > 0) restoredCounts.typeDefinitions = payload.typeDefinitions!.length

  for (const item of payload.statusDefinitions ?? []) {
    const { current, referenceCount } = statusCurrents.get(item.key)!
    const next = normalizeContentStatusDefinition(item.definition)
    const revision = current.revision + 1
    const version = current.version + 1
    const hash = await canonicalContentMigrationHash(next)
    writes.push(
      { statement: sql`${definitionVersionInsert({ kind: 'status', key: item.key, revision, canonicalHash: hash, definition: next as unknown as ContentSchemaValue, origin: 'db' })} RETURNING definition_key`, affectedRows: 1 },
      { statement: sql`UPDATE content_status_definitions SET version = ${version}, current_revision = ${revision}, active = ${item.active}, canonical_hash = ${hash}, definition = ${JSON.stringify(next)}, updated_at = ${now} WHERE key = ${item.key} AND version = ${current.version} RETURNING key`, affectedRows: 1 },
      { statement: sql`UPDATE content_entries SET status_definition_revision = ${revision} WHERE status = ${item.key}`, affectedRows: opts.compactEntries ? referenceCount : undefined },
    )
  }
  if ((payload.statusDefinitions ?? []).length > 0) restoredCounts.statusDefinitions = payload.statusDefinitions!.length

  const result: ContentBackupRestoreResult = Object.freeze({ operationId: input.operationId, manifestId: destination.manifest.id, destinationCorpusHash: input.destinationCorpusHash, restoredCounts: Object.freeze(restoredCounts) })
  const receipt: RestoreReceipt = { requestHash, principalScope: scope, result: result as unknown as ContentSchemaValue,
    restoreAuthority: { policyVersion, typeKeys: destination.typeKeys } }
  writes.push({ statement: sql`${definitionReceiptInsert({ operationId: input.operationId, kind: contentRestoreKind, payload: receipt })} RETURNING id`, affectedRows: 1 })
  const event: ContentDefinitionEvent = {
    id: crypto.randomUUID(), version: 1, kind: 'backupRestored', operationId: input.operationId,
    userId: actor.userId, manifestId: destination.manifest.id, destinationCorpusHash: input.destinationCorpusHash,
    restoredCounts: result.restoredCounts, authorizationPolicyVersion: policyVersion,
  }
  return { result, mutation: { writes, event } }
}

export async function restoreContentBackup(
  db: ContentDefinitionExecutor,
  actor: Actor,
  input: ContentBackupRestoreInput,
  authorization: ContentDefinitionAuthorization,
  onChange: OnDefinitionChange | undefined,
  deps: ContentDestructiveDependencies,
  { codeTypes, codeStatuses }: Pick<RestoreEvidenceOptions, 'codeTypes' | 'codeStatuses'> = {},
): Promise<ContentBackupRestoreResult> {
  const { result, mutation } = await planRestoreContentBackup(db, actor, input, authorization, deps, { codeTypes, codeStatuses, lockParentRows: true })
  if (mutation) {
    for (const write of mutation.writes) {
      const rows = await readRows(db, write.statement)
      if (write.affectedRows !== undefined && rows.length !== write.affectedRows) {
        throw new ContentDefinitionError('stale-impact', 'restore destination changed during the write')
      }
    }
    await saveAlong(db, onChange?.(mutation.event))
  }
  return result
}

export const __contentRestoreInternals = /* @__PURE__ */ Object.freeze({ planPreviewContentRestore, planRestoreContentBackup })
