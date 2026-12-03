import type { D1PreparedContribution } from '@openprim/db/sqlite/d1'
import type { ContentPrincipal } from './authz.js'
import {
  __contentTypeChangeInternals,
  type ContentDefinitionImpact,
  type ContentDestructiveDependencies,
  type ContentTypeApplyInput,
  type ContentTypeChangeStrategy,
  type ContentTypePreviewInput,
} from './definition-lifecycle.js'
import {
  definitionD1Reads,
  prepareDefinitionImpactD1,
  prepareDefinitionMutationD1,
  type ContentDefinitionD1ChangeDependencies,
  type D1DefinitionDb,
} from './definition-change-d1.js'
import { ContentDefinitionError, type CodeContentType, type ResolvedContentType } from './registry.js'
import type { TypeReassignmentOptions } from './type-reassignment.js'

export type ContentTypeD1Dependencies = ContentDefinitionD1ChangeDependencies

function assertD1TypeStrategies(strategies: readonly ContentTypeChangeStrategy[]): void {
  if (!Array.isArray(strategies) || strategies.length === 0 || strategies.some(strategy => typeof strategy?.kind !== 'string')) {
    throw new ContentDefinitionError('invalid-definition', 'expected a content type change strategy', 'strategies')
  }
}

const typeKey = /^[a-z][a-z0-9_-]{0,63}$/
const impactToken = /^[a-f0-9]{64}$/

export async function preparePreviewContentTypeChangeD1(
  db: D1DefinitionDb,
  principal: ContentPrincipal,
  input: ContentTypePreviewInput,
  deps: ContentTypeD1Dependencies,
  opts: TypeReassignmentOptions = {},
): Promise<D1PreparedContribution<ContentDefinitionImpact>> {
  assertD1TypeStrategies(input.strategies)
  if (typeof input.key !== 'string' || !typeKey.test(input.key) ||
      !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1 ||
      (input.patch !== undefined && (!input.patch || typeof input.patch !== 'object' || Array.isArray(input.patch)))) {
    throw new ContentDefinitionError('invalid-definition', 'expected a valid content type key, version and patch')
  }
  const evidence = definitionD1Reads(db, deps)
  const plan = await __contentTypeChangeInternals.planTypeImpact(evidence.reader, principal, input, evidence.authorization, opts)
  return prepareDefinitionImpactD1(evidence, plan)
}

export async function prepareApplyContentTypeChangeD1(
  db: D1DefinitionDb,
  principal: ContentPrincipal,
  input: ContentTypeApplyInput,
  deps: ContentTypeD1Dependencies,
  opts: TypeReassignmentOptions & { destructive?: ContentDestructiveDependencies } = {},
): Promise<D1PreparedContribution<ResolvedContentType | null>> {
  assertD1TypeStrategies(input.strategies)
  if (typeof input.impactToken !== 'string' || !impactToken.test(input.impactToken) ||
      typeof input.operationId !== 'string' || !input.operationId.trim() || input.operationId.length > 256) {
    throw new ContentDefinitionError('invalid-definition', 'expected a valid impact token and operation ID')
  }
  const evidence = definitionD1Reads(db, deps)
  const plan = await __contentTypeChangeInternals.planContentTypeChange(evidence.reader, principal, input, evidence.authorization, opts)
  const mutation = plan.mutation
  return prepareDefinitionMutationD1(evidence, deps, {
    result: plan.result,
    ...(mutation ? { mutation: { ...mutation, statements: [...mutation.strategies, ...mutation.statements] } } : {}),
  })
}
