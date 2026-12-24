import { d1AssertPreviousChanges, type D1PreparedContribution } from '@openprim/db/sqlite/d1'
import type { Actor } from '@openprim/util/actor'
import {
  definitionD1Contribution,
  definitionD1Reads,
  prepareDefinitionMutationD1,
  type ContentDefinitionD1ChangeDependencies,
  type D1DefinitionDb,
} from './definition-change-d1.js'
import {
  __contentRestoreInternals,
  type ContentBackupManifest,
  type ContentBackupRestoreInput,
  type ContentBackupRestorePreview,
  type ContentBackupRestoreResult,
  type ContentDestructiveDependencies,
} from './definition-lifecycle.js'
import { ContentDefinitionError, type CodeContentType } from './registry.js'
import type { CodeContentStatus } from './status.js'

export type ContentBackupRestoreD1Dependencies = ContentDefinitionD1ChangeDependencies
type RestoreSources = { codeTypes?: readonly CodeContentType[]; codeStatuses?: readonly CodeContentStatus[] }

export async function preparePreviewContentBackupRestoreD1(
  db: D1DefinitionDb,
  actor: Actor,
  manifest: ContentBackupManifest,
  deps: ContentBackupRestoreD1Dependencies,
  destructive: ContentDestructiveDependencies,
  sources: RestoreSources = {},
): Promise<D1PreparedContribution<ContentBackupRestorePreview>> {
  const evidence = definitionD1Reads(db, deps)
  const result = await __contentRestoreInternals.planPreviewContentRestore(evidence.reader, actor, manifest,
    evidence.authorization, destructive, { ...sources, compactEntries: true })
  return definitionD1Contribution(evidence.guards, result)
}

export async function prepareRestoreContentBackupD1(
  db: D1DefinitionDb,
  actor: Actor,
  input: ContentBackupRestoreInput,
  deps: ContentBackupRestoreD1Dependencies,
  destructive: ContentDestructiveDependencies,
  sources: RestoreSources = {},
): Promise<D1PreparedContribution<ContentBackupRestoreResult>> {
  if (typeof input.destinationCorpusHash !== 'string' || !/^[a-f0-9]{64}$/.test(input.destinationCorpusHash) ||
      typeof input.operationId !== 'string' || !input.operationId.trim() || input.operationId.length > 256) {
    throw new ContentDefinitionError('invalid-definition', 'expected a valid destination hash and operation ID')
  }
  const evidence = definitionD1Reads(db, deps)
  const plan = await __contentRestoreInternals.planRestoreContentBackup(evidence.reader, actor, input,
    evidence.authorization, destructive, { ...sources, compactEntries: true })
  const mutation = plan.mutation
  return prepareDefinitionMutationD1(evidence, deps, {
    result: plan.result,
    ...(mutation ? { mutation: { event: mutation.event, statements: mutation.writes.flatMap(write =>
      write.affectedRows === undefined ? [write.statement] : [write.statement, d1AssertPreviousChanges(write.affectedRows)]) } } : {}),
  })
}
