import { sql, type SQL } from 'drizzle-orm'
import type { D1PreparedContribution } from '@openprim/db/sqlite/d1'
import type { ContentPrincipal } from './authz.js'
import {
  __contentCodeReconciliationInternals as lifecycle,
  definitionImpactResult,
  type applyContentCodeReconciliation,
  type previewContentCodeReconciliation,
  type CodeContentRegistrySnapshot,
  type ContentCodeReconciliationPlan,
  type ContentDefinitionEvent,
  type ContentDestructiveDependencies,
  type StoredImpactPlan,
} from './definition-lifecycle.js'
import {
  definitionD1Contribution,
  definitionD1Reads,
  prepareDefinitionMutationD1,
  type ContentDefinitionD1ChangeDependencies,
  type D1DefinitionDb,
} from './definition-change-d1.js'
import { canonicalContentMigrationHash as hash } from './migrations/content-model.js'
import {
  __contentRegistryInternals,
  ContentDefinitionError,
  definitionReceiptInsert,
  principalScope,
  readDefinitionReceipt,
  type ContentDefinitionExecutor,
} from './registry.js'
import type { ContentSchemaValue } from './schema.js'
import { __contentStatusInternals } from './status.js'
import type { ContentTypeReassignmentCompatibility } from './type-reassignment.js'

type PreviewInput = Parameters<typeof previewContentCodeReconciliation>[2]
type ApplyInput = Parameters<typeof applyContentCodeReconciliation>[2]
type Proposed = Pick<PreviewInput, 'next' | 'typeStrategies' | 'statusStrategies'>

/**
 * Authorize the deployment when no key is provided. For a type key, assert current
 * definition management and audited type-wide migration authority.
 */
export type ContentCodeReconciliationD1Dependencies = ContentDefinitionD1ChangeDependencies & {
  readonly reassignment?: ContentTypeReassignmentCompatibility
}

interface StoredPlan extends Proposed {
  readonly version: 1
  readonly currentVersion: string
  readonly registryHash: string
  readonly nextCanonicalHash: string
  readonly policyVersion: string
  readonly principalScope: string
  readonly typeKeys: readonly string[]
  readonly typeImpacts: readonly StoredImpactPlan[]
  readonly statusImpacts: readonly StoredImpactPlan[]
}

type Evidence = ReturnType<typeof definitionD1Reads>
const keyPattern = /^[a-z][a-z0-9_-]{0,63}$/
const hashPattern = /^[a-f0-9]{64}$/
const planKind = 'code-registry-impact-d1'
const receiptKind = 'definition:reconcile:code:d1'
const reject = { kind: 'reject' } as const

function plain(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
}

function checkedProposal(input: Proposed): Proposed {
  if (!plain(input.next) || !Array.isArray(input.next.types) || !Array.isArray(input.next.statuses) ||
      !input.next.types.every(plain) || !input.next.statuses.every(plain) ||
      !plain(input.typeStrategies) || !plain(input.statusStrategies)) {
    throw new ContentDefinitionError('invalid-definition', 'expected a code registry and strategy maps')
  }
  const next = lifecycle.normalizedCodeSnapshot(input.next)
  if (next.types.some(type => !type.active)) {
    throw new ContentDefinitionError('invalid-definition', 'omit a code type to deactivate it')
  }
  for (const [key, strategies] of Object.entries(input.typeStrategies)) {
    if (!keyPattern.test(key)) throw new ContentDefinitionError('invalid-definition', 'invalid type strategy key')
    lifecycle.validateStrategies(strategies)
  }
  for (const [key, strategy] of Object.entries(input.statusStrategies)) {
    if (!keyPattern.test(key) || !plain(strategy) ||
        (strategy.kind !== 'reject' && (strategy.kind !== 'map' || typeof strategy.targetStatusKey !== 'string' ||
          !keyPattern.test(strategy.targetStatusKey) || strategy.targetStatusKey === key))) {
      throw new ContentDefinitionError('invalid-definition', 'invalid status strategy')
    }
  }
  return { next, typeStrategies: input.typeStrategies, statusStrategies: input.statusStrategies }
}

async function readRegistry(db: ContentDefinitionExecutor) {
  const rawTypes = await __contentRegistryInternals.definitionRows(db, 'type')
  const rawStatuses = await __contentStatusInternals.statusRows(db)
  const types = [...rawTypes].sort((a, b) => a.key.localeCompare(b.key))
  const statuses = [...rawStatuses].sort((a, b) => a.key.localeCompare(b.key))
  const code = (rows: typeof types) => rows.filter(row => row.origin === 'code').map(row => ({
    key: row.key, hash: row.canonicalHash, version: Number(row.version), active: __contentRegistryInternals.bool(row.active),
  }))
  return { types, statuses, version: await hash({ types: code(types), statuses: code(statuses) }) }
}

async function authority(evidence: Evidence, principal: ContentPrincipal) {
  const { policyVersion } = await evidence.authorization.assert(evidence.reader, principal, 'reconcileCode')
  const checkedKeys = new Set<string>()
  async function checkTypes(keys: readonly string[]) {
    for (const key of keys) {
      if (checkedKeys.has(key)) continue
      const current = await evidence.authorization.assert(evidence.reader, principal, 'reconcileCode', key)
      if (current.policyVersion !== policyVersion) {
        throw new ContentDefinitionError('authorization-drift', 'reconciliation authority policy differs by scope')
      }
      checkedKeys.add(key)
    }
  }
  return { policyVersion, checkTypes }
}

async function changedDefinitions<Row extends { key: string; canonicalHash: string; origin: string; active: unknown },
  Definition extends { key: string; origin: 'code' }>(
  rows: readonly Row[],
  next: ReadonlyMap<string, Definition>,
) {
  const changes: { row: Row; proposal: Definition | undefined }[] = []
  for (const row of rows) {
    const proposal = next.get(row.key)
    if (!proposal) {
      if (row.origin === 'code' && __contentRegistryInternals.bool(row.active)) changes.push({ row, proposal })
      continue
    }
    const { origin: _origin, ...definition } = proposal
    if (row.origin !== 'code' || !__contentRegistryInternals.bool(row.active) || row.canonicalHash !== await hash(definition)) {
      changes.push({ row, proposal })
    }
  }
  return changes
}

async function observe(
  db: ContentDefinitionExecutor,
  principal: ContentPrincipal,
  scope: Awaited<ReturnType<typeof authority>>,
  input: Proposed,
  expectedCurrentVersion: string,
  opts: Pick<ContentCodeReconciliationD1Dependencies, 'reassignment'>,
  staleCode: 'stale-definition' | 'stale-impact' = 'stale-definition',
) {
  const registry = await readRegistry(db)
  if (registry.version !== expectedCurrentVersion) {
    throw new ContentDefinitionError(staleCode, 'code registry version changed')
  }
  const nextTypes = new Map(input.next.types.map(type => [type.key, type]))
  const nextStatuses = new Map(input.next.statuses.map(status => [status.key, status]))
  const typeChanges = await changedDefinitions(registry.types, nextTypes)
  const statusChanges = await changedDefinitions(registry.statuses, nextStatuses)
  const typeKeys = new Set(typeChanges.map(({ row }) => row.key))
  const existingTypes = new Map(registry.types.map(row => [row.key, lifecycle.resolvedTypeRow(row)]))
  const move = lifecycle.codeReassignmentIntent(input.typeStrategies, input.statusStrategies)
  if (move) {
    if (nextTypes.has(move.source)) throw new ContentDefinitionError('strategy-conflict', 'code reassignment must remove the source type')
    typeKeys.add(move.source)
    typeKeys.add(move.target)
  }
  for (const type of input.next.types) if (!existingTypes.has(type.key)) typeKeys.add(type.key)
  const affectedStatusKeys = new Set(statusChanges.map(({ row }) => row.key))
  for (const type of [...existingTypes.values(), ...input.next.types]) {
    if (type.statusKeys?.some(key => affectedStatusKeys.has(key))) typeKeys.add(type.key)
  }
  if (affectedStatusKeys.size) {
    const affectedTypes = await db.execute<{ type: string }>(sql`SELECT DISTINCT type FROM content_entries
      WHERE status IN (SELECT value FROM json_each(${JSON.stringify([...affectedStatusKeys])}))`)
    for (const row of affectedTypes) typeKeys.add(row.type)
  }
  const keys = [...typeKeys].sort()
  await scope.checkTypes(keys)
  lifecycle.validateCodeContentRoutes([...existingTypes.values()], input.next)
  const reassignment = move ? await lifecycle.planCodeTypeReassignment(db, move, existingTypes.get(move.source),
    (await lifecycle.planCodeRegistryWrites(registry.types, registry.statuses, input.next)).changedKeys, opts) : undefined
  const newKeys = [
    ...input.next.types.filter(type => !existingTypes.has(type.key)).map(type => ['type', type.key]),
    ...input.next.statuses.filter(status => !registry.statuses.some(row => row.key === status.key)).map(status => ['status', status.key]),
  ]
  if (newKeys.length && (await db.execute(sql`SELECT 1 AS taken FROM content_definition_versions AS history
    JOIN json_each(${JSON.stringify(newKeys)}) AS identity
      ON history.definition_kind = json_extract(identity.value, '$[0]')
      AND history.definition_key = json_extract(identity.value, '$[1]') LIMIT 1`)).length) {
    throw new ContentDefinitionError('definition-conflict', 'a code key has retained historical identity')
  }

  const typeImpacts = []
  for (const { row, proposal } of typeChanges) {
    const current = existingTypes.get(row.key)!
    const next = proposal ?? { ...current, active: false }
    const { rows, impact, evidence } = await lifecycle.typeImpactEvidence(db, current, next, true)
    if (!proposal && rows.length) impact.incompatibilities.push('deactivate-with-entries')
    const strategies = Object.hasOwn(input.typeStrategies, row.key) ? input.typeStrategies[row.key]! : [reject]
    const stored: StoredImpactPlan = {
      definitionKind: 'type', key: row.key, expectedVersion: current.version, policyVersion: scope.policyVersion,
      corpusVersion: evidence.version, corpusHash: evidence.hash, affectedCounts: impact.counts,
      incompatibilities: [...new Set(impact.incompatibilities)].sort(),
      request: { codeReconciliation: true, remove: !proposal,
        ...(reassignment && row.key === move?.source ? { reassignmentEvidence: reassignment.evidence } : {}) },
      strategyHash: await hash(strategies),
    }
    typeImpacts.push({ stored, current, next, rows, strategies })
  }

  const statusImpacts = []
  for (const { row, proposal } of statusChanges) {
    const current = lifecycle.resolvedStatusRow(row)
    const rows = await lifecycle.statusCorpus(db, row.key, true)
    const evidence = await lifecycle.corpusEvidence(rows)
    const requiresMapping = rows.length > 0 && (!proposal || !lifecycle.contentCodeStatusMappingCompatible(current, proposal))
    const strategy = Object.hasOwn(input.statusStrategies, row.key) ? input.statusStrategies[row.key]! : reject
    const stored: StoredImpactPlan = {
      definitionKind: 'status', key: row.key, expectedVersion: current.version, policyVersion: scope.policyVersion,
      corpusVersion: evidence.version, corpusHash: evidence.hash, affectedCounts: { entries: rows.length },
      incompatibilities: requiresMapping ? ['status-in-use'] : [],
      request: { codeReconciliation: true, remove: !proposal },
      strategyHash: await hash(strategy),
    }
    statusImpacts.push({ stored, current, strategy, rows, requiresMapping })
  }
  const stored: StoredPlan = {
    ...input, version: 1, currentVersion: registry.version, nextCanonicalHash: await hash(input.next),
    registryHash: await hash({ types: registry.types, statuses: registry.statuses }),
    typeKeys: keys, policyVersion: scope.policyVersion, principalScope: principalScope(principal),
    typeImpacts: typeImpacts.map(impact => impact.stored), statusImpacts: statusImpacts.map(impact => impact.stored),
  }
  return { stored, registry, existingTypes, nextTypes, typeImpacts, statusImpacts, reassignment }
}

async function readRetainedPlan(db: ContentDefinitionExecutor, token: string): Promise<StoredPlan | undefined> {
  const [row] = await db.execute<{ kind: string; state: string; payload: unknown }>(sql`
    SELECT kind, state, payload FROM content_lifecycle_journal WHERE operation_id = ${'code-impact-d1:' + token}`)
  if (!row) return
  if (row.kind === planKind && row.state === 'prepared' && typeof row.payload === 'string') {
    try {
      const plan = JSON.parse(row.payload) as StoredPlan
      if (plan.version === 1 && await hash(plan) === token) return plan
    } catch {
      // Corrupt retained evidence is handled as stale.
    }
  }
  throw new ContentDefinitionError('stale-impact', 'code reconciliation evidence is unavailable')
}

async function definitionImpacts(impacts: readonly StoredImpactPlan[]) {
  return Object.freeze(await Promise.all(impacts.map(async impact => definitionImpactResult(impact, await hash(impact)))))
}

export async function prepareReadContentCodeRegistryVersionD1(
  db: D1DefinitionDb, principal: ContentPrincipal, deps: ContentCodeReconciliationD1Dependencies,
): Promise<D1PreparedContribution<string>> {
  const evidence = definitionD1Reads(db, deps)
  await authority(evidence, principal)
  const registry = await readRegistry(evidence.reader)
  return definitionD1Contribution(evidence.guards, registry.version)
}

export async function preparePreviewContentCodeReconciliationD1(
  db: D1DefinitionDb, principal: ContentPrincipal, input: PreviewInput, deps: ContentCodeReconciliationD1Dependencies,
): Promise<D1PreparedContribution<ContentCodeReconciliationPlan>> {
  if (typeof input.expectedCurrentVersion !== 'string' || !hashPattern.test(input.expectedCurrentVersion)) {
    throw new ContentDefinitionError('invalid-definition', 'expected a valid current code registry version')
  }
  const proposal = checkedProposal(input)
  const evidence = definitionD1Reads(db, deps)
  const scope = await authority(evidence, principal)
  const { stored } = await observe(evidence.reader, principal, scope, proposal, input.expectedCurrentVersion, deps)
  const token = await hash(stored)
  if (!await readRetainedPlan(evidence.reader, token)) {
    const now = new Date().toISOString()
    evidence.guards.push(evidence.prepared.prepare(sql`INSERT INTO content_lifecycle_journal
      (id, operation_id, kind, state, payload, created_at, updated_at)
      VALUES (${crypto.randomUUID()}, ${'code-impact-d1:' + token}, ${planKind}, 'prepared', ${JSON.stringify(stored)}, ${now}, ${now})`))
  }
  return definitionD1Contribution(evidence.guards, Object.freeze({
    token, fromVersion: stored.currentVersion, nextCanonicalHash: stored.nextCanonicalHash,
    typeImpacts: await definitionImpacts(stored.typeImpacts), statusImpacts: await definitionImpacts(stored.statusImpacts),
  }))
}

async function migrationStatements(
  db: ContentDefinitionExecutor,
  observed: Awaited<ReturnType<typeof observe>>,
  registryWrites: Awaited<ReturnType<typeof lifecycle.planCodeRegistryWrites>>,
  destructive?: ContentDestructiveDependencies,
) {
  const statements: SQL[] = []
  const backups = []
  const statusRows = new Map(observed.registry.statuses.map(row => [row.key, lifecycle.resolvedStatusRow(row)]))
  const statusTargets = registryWrites.statusTargets
  const mapped = new Map<string, readonly [string, string, string, number]>()
  const retainedTargets = new Map<string, { key: string; revision: number; canonicalHash: string }>()
  const changed = new Set(registryWrites.changedKeys)

  function addMapping(typeKey: string, from: string, to: string) {
    const source = statusRows.get(from)
    const target = statusTargets.get(to) ?? (statusRows.get(to)?.origin === 'db' ? statusRows.get(to) : undefined)
    const type = observed.nextTypes.get(typeKey) ?? observed.existingTypes.get(typeKey)
    if (!source || !target?.active || !type || from === to || !lifecycle.contentCodeStatusMappingCompatible(source, target) ||
        (type.statusKeys && !type.statusKeys.includes(to))) {
      throw new ContentDefinitionError('strategy-conflict', 'status mapping requires a compatible target allowed by the deployed type')
    }
    const identity = JSON.stringify([typeKey, from])
    const previous = mapped.get(identity)
    if (previous && previous[2] !== to) {
      throw new ContentDefinitionError('strategy-conflict', 'type and status strategies map the same entry differently')
    }
    mapped.set(identity, [typeKey, from, to, target.revision])
    if (!changed.has('status:' + to)) retainedTargets.set(to, target)
  }

  for (const { stored, current, next, rows, strategies } of observed.typeImpacts) {
    if (observed.reassignment && strategies.some(strategy => strategy.kind === 'reassignType')) {
      statements.push(observed.reassignment.statement)
      continue
    }
    lifecycle.typeStrategyCoverage({ strategies }, current, next, stored)
    for (const strategy of strategies) {
      if (strategy.kind === 'mapStatus') {
        for (const [from, to] of Object.entries(strategy.mappings)) {
          if (rows.some(row => row.status === from)) addMapping(current.key, from, to)
        }
      }
    }
    backups.push(...await lifecycle.verifyBackups(db, stored, strategies, destructive))
    statements.push(...await lifecycle.planTypeStrategyWrites(db, current.key, strategies.filter(strategy => strategy.kind !== 'mapStatus'), {}))
  }

  for (const { stored, current, strategy, rows, requiresMapping } of observed.statusImpacts) {
    if (strategy.kind === 'map') {
      for (const typeKey of new Set(rows.map(row => row.type))) {
        addMapping(typeKey, current.key, strategy.targetStatusKey)
      }
    } else if (requiresMapping) {
      throw new ContentDefinitionError('strategy-conflict', 'code status still requires a compatible mapping')
    }
    if (plain(stored.request) && stored.request.remove) {
      const effectiveTypes = [...observed.existingTypes.values()].filter(type => type.origin === 'db' && !observed.nextTypes.has(type.key))
      if (effectiveTypes.some(type => type.active && type.statusKeys?.includes(current.key))) {
        throw new ContentDefinitionError('strategy-conflict', 'an active database type still declares the removed status')
      }
    }
  }
  if (retainedTargets.size) {
    const revisions = await db.execute<{ key: string; revision: number; canonicalHash: string; definition: unknown }>(sql`
      SELECT version.definition_key AS key, version.revision, version.canonical_hash AS "canonicalHash", version.definition
      FROM content_definition_versions AS version JOIN json_each(${JSON.stringify([...retainedTargets.values()])}) AS target
        ON version.definition_key = json_extract(target.value, '$.key') AND version.revision = json_extract(target.value, '$.revision')
      WHERE version.definition_kind = 'status'`)
    if (revisions.length !== retainedTargets.size) {
      throw new ContentDefinitionError('strategy-conflict', 'status mapping destination is missing its current immutable revision')
    }
    for (const revision of revisions) {
      const expected = retainedTargets.get(revision.key)!
      if (revision.canonicalHash !== expected.canonicalHash || !await lifecycle.matchesStoredDefinitionHash(revision.definition, expected.canonicalHash)) {
        throw new ContentDefinitionError('strategy-conflict', 'status mapping destination has mismatched immutable revision bytes')
      }
    }
  }
  if (mapped.size) {
    statements.push(sql`WITH mappings AS (
      SELECT json_extract(value, '$[0]') AS type_key, json_extract(value, '$[1]') AS source_status,
        json_extract(value, '$[2]') AS target_status, json_extract(value, '$[3]') AS target_revision
      FROM json_each(${JSON.stringify([...mapped.values()])})
    )
    UPDATE content_entries SET status = mappings.target_status, status_definition_revision = mappings.target_revision
    FROM mappings WHERE content_entries.type = mappings.type_key AND content_entries.status = mappings.source_status`)
  }
  return { statements, backups }
}

export async function prepareApplyContentCodeReconciliationD1(
  db: D1DefinitionDb, principal: ContentPrincipal, input: ApplyInput, deps: ContentCodeReconciliationD1Dependencies,
  destructive?: ContentDestructiveDependencies,
): Promise<D1PreparedContribution<CodeContentRegistrySnapshot>> {
  if (typeof input.planToken !== 'string' || !hashPattern.test(input.planToken) ||
      typeof input.operationId !== 'string' || !input.operationId.trim() || input.operationId.length > 256) {
    throw new ContentDefinitionError('invalid-definition', 'expected a valid plan token and operation ID')
  }
  const proposal = checkedProposal(input)
  const evidence = definitionD1Reads(db, deps)
  const scope = await authority(evidence, principal)
  const plan = await readRetainedPlan(evidence.reader, input.planToken)
  const principalKey = principalScope(principal)
  if (!plan || plan.principalScope !== principalKey) {
    throw new ContentDefinitionError('stale-impact', 'code reconciliation evidence is unavailable')
  }
  if (plan.policyVersion !== scope.policyVersion) {
    throw new ContentDefinitionError('authorization-drift', 'reconciliation authority changed since preview')
  }
  await scope.checkTypes(plan.typeKeys)
  if (await hash(proposal) !== await hash({ next: plan.next, typeStrategies: plan.typeStrategies, statusStrategies: plan.statusStrategies })) {
    throw new ContentDefinitionError('stale-impact', 'code registry or strategies differ from preview')
  }
  const requestHash = await hash({ planToken: input.planToken, proposal })
  const replay = await readDefinitionReceipt(evidence.reader, input.operationId, receiptKind)
  if (replay) {
    if (replay.requestHash !== requestHash || replay.principalScope !== principalKey || await hash(replay.result) !== plan.nextCanonicalHash) {
      throw new ContentDefinitionError('operation-conflict', 'operation ID was used for a different code deployment')
    }
    return definitionD1Contribution(evidence.guards, proposal.next)
  }

  const observed = await observe(evidence.reader, principal, scope, proposal, plan.currentVersion, deps, 'stale-impact')
  if (await hash(observed.stored) !== input.planToken) {
    throw new ContentDefinitionError('stale-impact', 'code reconciliation registry or corpus has changed since preview')
  }
  const registryWrites = await lifecycle.planCodeRegistryWrites(observed.registry.types, observed.registry.statuses, proposal.next)
  const migrations = await migrationStatements(evidence.reader, observed, registryWrites, destructive)
  const receipt = definitionReceiptInsert({ operationId: input.operationId, kind: receiptKind, payload: {
    requestHash, principalScope: principalKey, result: proposal.next as unknown as ContentSchemaValue,
  } })
  const impacts = [...plan.typeImpacts, ...plan.statusImpacts]
  const affectedCounts = Object.fromEntries(impacts.flatMap(impact => Object.entries(impact.affectedCounts)
    .map(([metric, count]) => [impact.definitionKind + ':' + impact.key + ':' + metric, count])))
  const event: ContentDefinitionEvent = {
    id: crypto.randomUUID(), version: 1, kind: 'codeRegistryReconciled', operationId: input.operationId, principalId: principal.id,
    fromVersion: plan.currentVersion, toVersion: proposal.next.version,
    impactToken: input.planToken, nextCanonicalHash: plan.nextCanonicalHash,
    changedKeys: Object.freeze(registryWrites.changedKeys.sort()),
    strategiesHash: await hash({ typeStrategies: plan.typeStrategies, statusStrategies: plan.statusStrategies }),
    authorizationPolicyVersion: plan.policyVersion,
    corpusHashes: Object.freeze([...new Set(impacts.map(impact => impact.corpusHash))].sort()),
    affectedCounts: Object.freeze(affectedCounts), backupIds: Object.freeze([...new Set(migrations.backups)].sort()),
  }
  return prepareDefinitionMutationD1(evidence, deps, {
    result: proposal.next, mutation: { statements: [...registryWrites.statements, ...migrations.statements, receipt], event },
  })
}
