import type { D1PreparedContribution } from '@openprim/db/sqlite/d1'
import type { Actor } from '@openprim/util/actor'
import {
  __contentStatusChangeInternals,
  type ContentDefinitionImpact,
  type ContentStatusApplyInput,
  type ContentStatusPreviewInput,
} from './definition-lifecycle.js'
import {
  definitionD1Reads,
  prepareDefinitionImpactD1,
  prepareDefinitionMutationD1,
  type ContentDefinitionD1ChangeDependencies,
  type D1DefinitionDb,
} from './definition-change-d1.js'
import { ContentDefinitionError } from './registry.js'
import type { CodeContentStatus, ContentStatusChangeStrategy, ResolvedContentStatus } from './status.js'

export type ContentStatusD1Dependencies = ContentDefinitionD1ChangeDependencies

function assertStrategy(strategy: ContentStatusChangeStrategy): void {
  if (strategy?.kind === 'reject') return
  if (strategy?.kind === 'map' && typeof strategy.targetStatusKey === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(strategy.targetStatusKey)) return
  throw new ContentDefinitionError('invalid-definition', 'expected a supported status change strategy', 'strategy')
}

export async function preparePreviewContentStatusChangeD1(
  db: D1DefinitionDb,
  actor: Actor,
  input: ContentStatusPreviewInput,
  deps: ContentStatusD1Dependencies,
  opts: { codeStatuses?: readonly CodeContentStatus[] } = {},
): Promise<D1PreparedContribution<ContentDefinitionImpact>> {
  assertStrategy(input.strategy)
  if (typeof input.key !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(input.key) ||
      !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1 ||
      (input.patch !== undefined && (!input.patch || typeof input.patch !== 'object' || Array.isArray(input.patch)))) {
    throw new ContentDefinitionError('invalid-definition', 'expected a valid status key, version and patch')
  }
  const evidence = definitionD1Reads(db, deps)
  const plan = await __contentStatusChangeInternals.planStatusImpact(evidence.reader, actor, input, evidence.authorization, opts)
  return prepareDefinitionImpactD1(evidence, plan)
}

export async function prepareApplyContentStatusChangeD1(
  db: D1DefinitionDb,
  actor: Actor,
  input: ContentStatusApplyInput,
  deps: ContentStatusD1Dependencies,
  opts: { codeStatuses?: readonly CodeContentStatus[] } = {},
): Promise<D1PreparedContribution<ResolvedContentStatus | null>> {
  assertStrategy(input.strategy)
  if (typeof input.impactToken !== 'string' || !/^[a-f0-9]{64}$/.test(input.impactToken) ||
      typeof input.operationId !== 'string' || !input.operationId.trim() || input.operationId.length > 256) {
    throw new ContentDefinitionError('invalid-definition', 'expected a valid impact token and operation ID')
  }
  const evidence = definitionD1Reads(db, deps)
  const plan = await __contentStatusChangeInternals.planContentStatusChange(evidence.reader, actor, input, evidence.authorization, opts)
  return prepareDefinitionMutationD1(evidence, deps, plan)
}
