import { isD1Client } from '@openprim/db/locking'
import type { D1Client, D1PreparedContribution } from '@openprim/db/sqlite/d1'
import type { Actor } from '@openprim/util/actor'
import {
  prepareApplyContentCodeReconciliationD1, preparePreviewContentCodeReconciliationD1, prepareReadContentCodeRegistryVersionD1,
} from './definition-code-d1.js'
import { prepareCreateContentStatusD1, prepareCreateContentTypeD1 } from './definition-creation-d1.js'
import * as onPostgres from './definition-lifecycle.js'
import type {
  CodeContentRegistrySnapshot, ContentBackupManifest, ContentBackupRestoreInput, ContentBackupRestorePreview, ContentBackupRestoreResult,
  ContentCodeReconciliationPlan, ContentDefinitionAuthorization, ContentDefinitionImpact, ContentDestructiveDependencies, ContentStatusApplyInput,
  ContentStatusPreviewInput, ContentTypeApplyInput, ContentTypePreviewInput, OnDefinitionChange,
} from './definition-lifecycle.js'
import { preparePreviewContentBackupRestoreD1, prepareRestoreContentBackupD1 } from './definition-restore-d1.js'
import { prepareApplyContentStatusChangeD1, preparePreviewContentStatusChangeD1 } from './definition-status-d1.js'
import { prepareApplyContentTypeChangeD1, preparePreviewContentTypeChangeD1 } from './definition-type-d1.js'
import { changedMeanwhile, D1_ATTEMPTS, postgres } from './one-write.js'
import type { ContentDb } from './query.js'
import * as types from './registry.js'
import type { CodeContentType, ContentTypeDefinition, ResolvedContentType } from './registry.js'
import type { ContentSchema, ContentTransaction } from './schema.js'
import * as statuses from './status.js'
import type { CodeContentStatus, ContentStatusDefinition, ResolvedContentStatus } from './status.js'
import type { ContentTypeReassignmentCompatibility } from './type-reassignment.js'

export interface DefinitionReadOptions {
  /** Throws when this person may not do it. What it reads with the `db` it gets has to be the same still when the change is saved. */
  authorization: ContentDefinitionAuthorization
  /** The types and statuses that your code defines, when you don't register them. */
  codeTypes?: readonly CodeContentType[]
  codeStatuses?: readonly CodeContentStatus[]
}

export interface DefinitionChangeOptions extends DefinitionReadOptions {
  /** Returns queries of yours, for example for an audit log. They are saved together with the change, or not at all. */
  onChange?: OnDefinitionChange
}

export interface ReassignmentOption {
  /** Which types can take over the entries of which others. */
  reassignment?: ContentTypeReassignmentCompatibility
}

export interface BackupOption {
  /** Where the backup is that a change needs when it deletes data. */
  destructive?: ContentDestructiveDependencies
}

/** On PostgreSQL a transaction, or a part of yours. On D1 one batch, and when something changed in between, it starts again. */
async function onBoth<T>(
  db: ContentDb,
  d1: (db: D1Client<ContentSchema>) => Promise<D1PreparedContribution<T>>,
  pg: (tx: ContentTransaction) => Promise<T>,
): Promise<T> {
  if (!isD1Client(db)) return postgres(db).transaction(pg)
  for (let attempt = 1; ; attempt++) {
    const { items, result } = await d1(db)
    try {
      await db.batch(items)
      return result
    } catch (error) {
      if (!changedMeanwhile(error)) throw error
      if (attempt === D1_ATTEMPTS) throw new types.ContentDefinitionError('stale-definition', 'somebody else changes the content types at the same time')
    }
  }
}

export function createContentType(
  db: ContentDb, actor: Actor, input: { definition: ContentTypeDefinition; operationId: string }, options: DefinitionChangeOptions,
): Promise<ResolvedContentType> {
  return onBoth(db, (d1) => prepareCreateContentTypeD1(d1, actor, input, options, options),
    (tx) => types.createContentType(tx, actor, input, options.authorization, options.onChange, options))
}

export function createContentStatus(
  db: ContentDb, actor: Actor, input: { definition: ContentStatusDefinition; operationId: string }, options: DefinitionChangeOptions,
): Promise<ResolvedContentStatus> {
  return onBoth(db, (d1) => prepareCreateContentStatusD1(d1, actor, input, options, options),
    (tx) => statuses.createContentStatus(tx, actor, input, options.authorization, options.onChange, options))
}

/** What a change would do to the entries. Give its `token` to `applyContentTypeChange`. */
export function previewContentTypeChange(
  db: ContentDb, actor: Actor, input: ContentTypePreviewInput, options: DefinitionReadOptions & ReassignmentOption,
): Promise<ContentDefinitionImpact> {
  return onBoth(db, (d1) => preparePreviewContentTypeChangeD1(d1, actor, input, options, options),
    (tx) => onPostgres.previewContentTypeChange(tx, actor, input, options.authorization, options))
}

/** Makes the change of a preview, unless something is different by now. `null` when the type is deleted. */
export function applyContentTypeChange(
  db: ContentDb, actor: Actor, input: ContentTypeApplyInput, options: DefinitionChangeOptions & ReassignmentOption & BackupOption,
): Promise<ResolvedContentType | null> {
  return onBoth(db, (d1) => prepareApplyContentTypeChangeD1(d1, actor, input, options, options),
    (tx) => onPostgres.applyContentTypeChange(tx, actor, input, options.authorization, options.onChange, options))
}

/** What a change would do to the entries. Give its `token` to `applyContentStatusChange`. */
export function previewContentStatusChange(
  db: ContentDb, actor: Actor, input: ContentStatusPreviewInput, options: DefinitionReadOptions,
): Promise<ContentDefinitionImpact> {
  return onBoth(db, (d1) => preparePreviewContentStatusChangeD1(d1, actor, input, options, options),
    (tx) => onPostgres.previewContentStatusChange(tx, actor, input, options.authorization, options))
}

/** Makes the change of a preview, unless something is different by now. `null` when the status is deleted. */
export function applyContentStatusChange(
  db: ContentDb, actor: Actor, input: ContentStatusApplyInput, options: DefinitionChangeOptions,
): Promise<ResolvedContentStatus | null> {
  return onBoth(db, (d1) => prepareApplyContentStatusChangeD1(d1, actor, input, options, options),
    (tx) => onPostgres.applyContentStatusChange(tx, actor, input, options.authorization, options.onChange, options))
}

/** Which types and statuses of your code the database has now, as the `expectedCurrentVersion` of a preview. */
export function readContentCodeRegistryVersion(db: ContentDb, actor: Actor, options: DefinitionReadOptions): Promise<string> {
  return onBoth(db, (d1) => prepareReadContentCodeRegistryVersionD1(d1, actor, options),
    (tx) => onPostgres.readContentCodeRegistryVersion(tx, actor, options.authorization))
}

/** What it would do to the entries when the types and statuses of your code change. */
export function previewContentCodeReconciliation(
  db: ContentDb, actor: Actor, input: Parameters<typeof onPostgres.previewContentCodeReconciliation>[2], options: DefinitionReadOptions & ReassignmentOption,
): Promise<ContentCodeReconciliationPlan> {
  return onBoth(db, (d1) => preparePreviewContentCodeReconciliationD1(d1, actor, input, options),
    (tx) => onPostgres.previewContentCodeReconciliation(tx, actor, input, options.authorization, options))
}

export function applyContentCodeReconciliation(
  db: ContentDb, actor: Actor, input: Parameters<typeof onPostgres.applyContentCodeReconciliation>[2],
  options: DefinitionChangeOptions & ReassignmentOption & BackupOption,
): Promise<CodeContentRegistrySnapshot> {
  return onBoth(db, (d1) => prepareApplyContentCodeReconciliationD1(d1, actor, input, options, options.destructive),
    (tx) => onPostgres.applyContentCodeReconciliation(tx, actor, input, options.authorization, options.onChange, options.destructive, options))
}

/** What `restoreContentBackup` needs: the backup, and what is there now. */
export function previewContentBackupRestore(
  db: ContentDb, actor: Actor, manifest: ContentBackupManifest, options: DefinitionReadOptions & Required<BackupOption>,
): Promise<ContentBackupRestorePreview> {
  return onBoth(db, (d1) => preparePreviewContentBackupRestoreD1(d1, actor, manifest, options, options.destructive, options),
    (tx) => onPostgres.__contentRestoreInternals.planPreviewContentRestore(tx, actor, manifest, options.authorization, options.destructive, options))
}

export function restoreContentBackup(
  db: ContentDb, actor: Actor, input: ContentBackupRestoreInput, options: DefinitionChangeOptions & Required<BackupOption>,
): Promise<ContentBackupRestoreResult> {
  return onBoth(db, (d1) => prepareRestoreContentBackupD1(d1, actor, input, options, options.destructive, options),
    (tx) => onPostgres.restoreContentBackup(tx, actor, input, options.authorization, options.onChange, options.destructive, options))
}
