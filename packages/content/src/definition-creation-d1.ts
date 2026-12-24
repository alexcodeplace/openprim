import type { D1PreparedContribution } from '@openprim/db/sqlite/d1'
import type { Actor } from '@openprim/util/actor'
import { definitionD1Reads, prepareDefinitionMutationD1, type D1DefinitionDb, type DefinitionD1Dependencies } from './definition-change-d1.js'
import { planCreateContentType, type CodeContentType, type ContentTypeDefinition, type ResolvedContentType } from './registry.js'
import { planCreateContentStatus, type CodeContentStatus, type ContentStatusDefinition, type ResolvedContentStatus } from './status.js'

export async function prepareCreateContentTypeD1(
  db: D1DefinitionDb,
  actor: Actor,
  input: { definition: ContentTypeDefinition; operationId: string },
  deps: DefinitionD1Dependencies,
  opts: { codeTypes?: readonly CodeContentType[] } = {},
): Promise<D1PreparedContribution<ResolvedContentType>> {
  const evidence = definitionD1Reads(db, deps)
  return prepareDefinitionMutationD1(evidence, deps, await planCreateContentType(evidence.reader, actor, input, deps.authorization, opts))
}

export async function prepareCreateContentStatusD1(
  db: D1DefinitionDb,
  actor: Actor,
  input: { definition: ContentStatusDefinition; operationId: string },
  deps: DefinitionD1Dependencies,
  opts: { codeStatuses?: readonly CodeContentStatus[] } = {},
): Promise<D1PreparedContribution<ResolvedContentStatus>> {
  const evidence = definitionD1Reads(db, deps)
  return prepareDefinitionMutationD1(evidence, deps, await planCreateContentStatus(evidence.reader, actor, input, deps.authorization, opts))
}
