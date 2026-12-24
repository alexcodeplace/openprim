import { isD1Client } from '@openprim/db/locking'
import { batchOnce } from '@openprim/db/one-write'
import type { D1BatchItem, D1Client, D1PreparedContribution } from '@openprim/db/d1'
import type { Actor } from '@openprim/util/actor'
import { sql, type SQLWrapper } from 'drizzle-orm'
import * as blocks from './blocks.js'
import type {
  CodeFieldBlock, FieldBlockChangeStrategy, FieldBlockDefinition, FieldBlockDefinitionImpact, FieldBlockDefinitionPatch, ResolvedFieldBlock,
} from './blocks.js'
import * as groups from './definition-lifecycle.js'
import {
  FieldsLifecycleError, readFieldsReceipt,
  type CodeFieldGroup, type FieldDefinitionImpact, type FieldGroupChangeStrategy, type FieldGroupPatch, type FieldsBackupManifest,
  type FieldsBackupPayload, type FieldsBackupRestoreEvent, type FieldsBackupRestoreResult, type FieldsBackupStore, type FieldsBackupVerificationInput,
  type FieldsDestructiveEvent, type FieldsGroupMigrationEvent, type ResolvedFieldGroup,
} from './definition-lifecycle.js'
import { exportOptionsPageBackup } from './export.js'
import { inTransaction, inTurn, orSayChanged, type FieldsDb } from './one-write.js'
import * as pages from './options.js'
import type {
  CodeOptionsPage, OptionsPageDeactivateStrategy, OptionsPageDefinition, OptionsPageImpact, OptionsPagePatch, ResolvedOptionsPage,
} from './options.js'
import type { FieldGroup, FieldsSchema, FieldsTransaction } from './schema.js'
import { contextOf, type FieldsCallOptions } from './types.js'

export type FieldsDefinitionEvent = FieldsGroupMigrationEvent | FieldsDestructiveEvent | FieldsBackupRestoreEvent

export interface FieldsDefinitionChange {
  readonly action: 'group.created' | 'group.changed' | 'block.created' | 'block.changed' | 'optionsPage.created' | 'optionsPage.changed' | 'backup.restored'
  readonly key: string
  readonly operationId: string
  readonly userId: string
  readonly at: Date
  /** `null` when it is deleted. */
  readonly after: ResolvedFieldGroup | ResolvedFieldBlock | ResolvedOptionsPage | FieldsBackupRestoreResult | null
  /** What happened to stored values, when the change deleted or restored some. */
  readonly detail?: FieldsDefinitionEvent
}

export interface FieldsDefinitionOptions extends FieldsCallOptions {
  /** The groups, blocks and pages that your code defines, when they are not in the database. */
  readonly codeGroups?: readonly CodeFieldGroup[]
  readonly codeBlocks?: readonly CodeFieldBlock[]
  readonly codePages?: readonly CodeOptionsPage[]
}

export interface FieldsDefinitionChangeOptions extends FieldsDefinitionOptions {
  /** Returns queries of yours, for example for an audit log. They are saved together with the change, or not at all. */
  readonly onChange?: (change: FieldsDefinitionChange) => readonly SQLWrapper[]
  /** Where the backup is that a change needs when it deletes values. */
  readonly backups?: FieldsBackupStore
}

export interface FieldsBackupTarget {
  readonly kind: 'group' | 'block' | 'optionsPage'
  readonly key: string
}

type Client = D1Client<FieldsSchema>
interface Told { event?: FieldsDefinitionEvent }

const read = <T>(db: FieldsDb, d1: (db: Client) => Promise<T>, pg: (tx: FieldsTransaction) => Promise<T>): Promise<T> =>
  isD1Client(db) ? d1(db) : inTransaction(db, pg)

/** The definition that a preview was for. The call that makes the change checks the rest of the token. */
function keyInToken(token: string): unknown {
  try {
    const bytes = new Uint8Array(token.split('.')[0]!.match(/../g)!.map((pair) => Number.parseInt(pair, 16)))
    const preview = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>
    return preview.groupKey ?? preview.blockKey ?? preview.pageKey
  } catch {
    throw new FieldsLifecycleError('validation', 'the preview is not a valid one', 'impactToken')
  }
}
function assertPreviewOf(key: string, token: string): void {
  if (keyInToken(token) !== key) throw new FieldsLifecycleError('validation', 'the preview is of another definition', 'key')
}

/**
 * On PostgreSQL a transaction, or a part of yours, and changes of definitions take turns. On D1 one batch, and when something
 * changed in between, it starts again. So `authorization` is asked before every try.
 */
async function change<T extends FieldsDefinitionChange['after']>(
  db: FieldsDb, actor: Actor, what: Pick<FieldsDefinitionChange, 'action' | 'key' | 'operationId'>, { onChange }: FieldsDefinitionChangeOptions,
  d1: (db: Client, told: Told) => Promise<D1PreparedContribution<T>>, pg: (tx: FieldsTransaction, told: Told) => Promise<T>,
): Promise<T> {
  const queriesFor = (after: FieldsDefinitionChange['after'], { event }: Told, repeated: boolean): readonly SQLWrapper[] => {
    const key = after && 'key' in after ? after.key : what.key
    return repeated ? [] : onChange?.({ ...what, key, userId: actor.userId, at: new Date(), after, ...(event ? { detail: event } : {}) }) ?? []
  }
  if (!isD1Client(db)) {
    return inTransaction(db, async (tx) => {
      await inTurn(tx, 'definitions')
      const told: Told = {}, repeated = await readFieldsReceipt(tx, what.operationId) !== null
      const after = await pg(tx, told)
      for (const query of queriesFor(after, told, repeated)) await tx.execute(query)
      return after
    })
  }
  const client = db
  return orSayChanged(() => batchOnce(client, async () => {
    const told: Told = {}, { items, result } = await d1(client, told)
    // Asked after `d1` has looked, so that both see the same. When it comes in between, the batch stops.
    const repeated = await readFieldsReceipt(client, what.operationId) !== null
    return { items: [...items, ...queriesFor(result, told, repeated).map((query) => client.prepare(query))], result }
  }))
}

// `change` asks `onChange` once at the end, so the calls below only note what happened to the values.
const nothing = (db: Pick<D1Client, 'prepare'>): readonly D1BatchItem[] => [db.prepare(sql`SELECT 1`)]
const notedOnD1 = (told: Told) => ({
  prepareAudit: (db: Pick<D1Client, 'prepare'>, event: FieldsDefinitionEvent) => { told.event = event; return nothing(db) },
  prepareOutbox: nothing,
})
const notedOnPostgres = (told: Told) => ({
  audit: { record: async (_tx: FieldsTransaction, event: FieldsDefinitionEvent) => { told.event = event } },
  outbox: { enqueue: async () => {} },
})
const deletionOnD1 = (client: Client, told: Told, backups: FieldsBackupStore | undefined) => backups && {
  ...notedOnD1(told),
  // What it reads is checked again in the batch that deletes the values. Without anything read, the deletion is refused.
  prepareBackup: async (_db: Pick<D1Client, 'prepare'>, input: FieldsBackupVerificationInput) => {
    const { reader, prepareGuards } = groups.observeBackupRestoreD1(client)
    const manifest = await backups.verify(reader, input.backupId, input.expectedScopeHash, input.corpusVersion, input.corpusHash, input.counts)
    return { manifest, items: prepareGuards() }
  },
}
const deletionOnPostgres = (told: Told, backups: FieldsBackupStore | undefined) => backups && { backups, effects: notedOnPostgres(told) }

export function createFieldGroup(
  db: FieldsDb, actor: Actor, input: { definition: FieldGroup; operationId: string }, options: FieldsDefinitionChangeOptions,
): Promise<ResolvedFieldGroup> {
  const { definition, operationId } = input, context = contextOf(actor, options), sources = { codeGroups: options.codeGroups, operationId }
  return change(db, actor, { action: 'group.created', key: definition.key, operationId }, options,
    (d1) => groups.prepareCreateFieldGroupD1(d1, definition, context, { ...sources, prepareAuthority: nothing }),
    (tx) => groups.createFieldGroup(tx, definition, context, sources))
}

/** What a change would do to stored values. Give its `token` to `applyFieldGroupChange`. */
export function previewFieldGroupChange(
  db: FieldsDb, actor: Actor, input: { key: string; expectedVersion: number; patch: FieldGroupPatch; strategy: FieldGroupChangeStrategy }, options: FieldsDefinitionOptions,
): Promise<FieldDefinitionImpact> {
  const args = [input.key, input.expectedVersion, input.patch, input.strategy, contextOf(actor, options), options] as const
  return read(db, (d1) => groups.previewFieldGroupChangeD1(d1, ...args), (tx) => groups.previewFieldGroupChange(tx, ...args))
}

/** Makes the change of a preview, unless something is different by now. */
export async function applyFieldGroupChange(
  db: FieldsDb, actor: Actor, input: { key: string; impactToken: string; strategy: FieldGroupChangeStrategy; operationId: string }, options: FieldsDefinitionChangeOptions,
): Promise<ResolvedFieldGroup | null> {
  const { key, impactToken, strategy, operationId } = input, { codeGroups, codeBlocks, backups } = options, context = contextOf(actor, options)
  assertPreviewOf(key, impactToken)
  return change(db, actor, { action: 'group.changed', key, operationId }, options,
    (d1, told) => groups.prepareApplyFieldGroupChangeD1(d1, impactToken, strategy, operationId, context,
      { codeGroups, codeBlocks, prepareAuthority: nothing, migrationEffects: notedOnD1(told), purgeEffects: deletionOnD1(d1, told, backups) }),
    (tx, told) => groups.applyFieldGroupChange(tx, impactToken, strategy, operationId, context, deletionOnPostgres(told, backups),
      { codeGroups, migrationEffects: { audit: notedOnPostgres(told).audit.record, enqueue: async () => {} } }))
}

export function createFieldBlock(
  db: FieldsDb, actor: Actor, input: { definition: FieldBlockDefinition; operationId: string }, options: FieldsDefinitionChangeOptions,
): Promise<ResolvedFieldBlock> {
  const { definition, operationId } = input, context = contextOf(actor, options), sources = { codeBlocks: options.codeBlocks, operationId }
  return change(db, actor, { action: 'block.created', key: definition.key, operationId }, options,
    (d1) => blocks.prepareCreateFieldBlockD1(d1, definition, context, { ...sources, prepareAuthority: nothing }),
    (tx) => blocks.createFieldBlock(tx, definition, context, sources))
}

/** What a change would do to stored documents. Give its `token` to `applyFieldBlockChange`. */
export function previewFieldBlockChange(
  db: FieldsDb, actor: Actor,
  input: { key: string; expectedVersion: number; patch?: FieldBlockDefinitionPatch; deactivate?: boolean; delete?: boolean; strategy: FieldBlockChangeStrategy },
  options: FieldsDefinitionOptions,
): Promise<FieldBlockDefinitionImpact> {
  const context = contextOf(actor, options)
  return read(db, (d1) => blocks.previewFieldBlockChangeD1(d1, context, input, options), (tx) => blocks.previewFieldBlockChange(tx, context, input, options))
}

/** Makes the change of a preview, unless something is different by now. `null` when the block is deleted. */
export async function applyFieldBlockChange(
  db: FieldsDb, actor: Actor, input: { key: string; impactToken: string; strategy: FieldBlockChangeStrategy; operationId: string }, options: FieldsDefinitionChangeOptions,
): Promise<ResolvedFieldBlock | null> {
  const { key, ...command } = input, { codeBlocks, backups } = options, context = contextOf(actor, options)
  assertPreviewOf(key, input.impactToken)
  return change(db, actor, { action: 'block.changed', key, operationId: input.operationId }, options,
    (d1, told) => blocks.prepareApplyFieldBlockChangeD1(d1, context, command, { codeBlocks, prepareAuthority: nothing, purgeEffects: deletionOnD1(d1, told, backups) }),
    (tx, told) => blocks.applyFieldBlockChange(tx, context, command, { codeBlocks, destructive: deletionOnPostgres(told, backups) }))
}

export function createOptionsPage(
  db: FieldsDb, actor: Actor, input: { definition: OptionsPageDefinition; operationId: string }, options: FieldsDefinitionChangeOptions,
): Promise<ResolvedOptionsPage> {
  const { definition, operationId } = input, context = contextOf(actor, options), sources = { codePages: options.codePages, operationId }
  return change(db, actor, { action: 'optionsPage.created', key: definition.key, operationId }, options,
    (d1) => pages.prepareCreateOptionsPageD1(d1, definition, context, { ...sources, prepareAuthority: nothing }),
    (tx) => pages.createOptionsPage(tx, definition, context, sources))
}

export function updateOptionsPage(
  db: FieldsDb, actor: Actor, input: { key: string; patch: OptionsPagePatch; expectedVersion: number; operationId: string }, options: FieldsDefinitionChangeOptions,
): Promise<ResolvedOptionsPage> {
  const { key, patch, expectedVersion, operationId } = input, context = contextOf(actor, options), sources = { codePages: options.codePages, operationId }
  return change(db, actor, { action: 'optionsPage.changed', key, operationId }, options,
    (d1) => pages.prepareUpdateOptionsPageD1(d1, key, patch, expectedVersion, context, { ...sources, prepareAuthority: nothing }),
    (tx) => pages.updateOptionsPage(tx, key, patch, expectedVersion, context, sources))
}

/** What happens to stored values when the page goes. Give its `token` to `applyOptionsPageDeactivation`. */
export function previewOptionsPageDeactivation(
  db: FieldsDb, actor: Actor, input: { key: string; expectedVersion: number }, options: FieldsDefinitionOptions,
): Promise<OptionsPageImpact> {
  const { key, expectedVersion } = input, context = contextOf(actor, options)
  return read(db, (d1) => pages.previewOptionsPageDeactivationD1(d1, key, expectedVersion, context, options),
    (tx) => pages.previewOptionsPageDeactivation(tx, key, expectedVersion, context))
}

export async function applyOptionsPageDeactivation(
  db: FieldsDb, actor: Actor, input: { key: string; impactToken: string; strategy: OptionsPageDeactivateStrategy; operationId: string }, options: FieldsDefinitionChangeOptions,
): Promise<ResolvedOptionsPage> {
  const { key, impactToken, strategy, operationId } = input, { codePages, backups } = options, context = contextOf(actor, options)
  assertPreviewOf(key, impactToken)
  return change(db, actor, { action: 'optionsPage.changed', key, operationId }, options,
    (d1, told) => pages.prepareApplyOptionsPageDeactivationD1(d1, key, impactToken, strategy, context,
      { codePages, operationId, prepareAuthority: nothing, destructive: deletionOnD1(d1, told, backups) }),
    (tx, told) => pages.applyOptionsPageDeactivation(tx, impactToken, strategy, operationId, context, deletionOnPostgres(told, backups)))
}

/** A group, block or options page with everything that is stored for it. Keep it where nobody can change it. */
export function exportFieldsBackup(db: FieldsDb, actor: Actor, { kind, key }: FieldsBackupTarget, options: FieldsDefinitionOptions): Promise<FieldsBackupPayload> {
  const context = contextOf(actor, options)
  if (kind === 'optionsPage') return read(db, (d1) => exportOptionsPageBackup(d1, key, context), (tx) => exportOptionsPageBackup(tx, key, context))
  if (kind === 'block') return read(db, (d1) => blocks.exportFieldBlockBackupD1(d1, key, context, options), (tx) => blocks.exportFieldBlockBackup(tx, key, context, options))
  return read(db, (d1) => groups.exportFieldGroupBackupD1(d1, key, context, options), (tx) => groups.exportFieldGroupBackup(tx, key, context, options))
}

/** Refuses a backup of another definition than the one that is named. */
const backupsOf = ({ kind, key }: FieldsBackupTarget, backups: FieldsBackupStore): FieldsBackupStore => ({
  verify: (...args) => backups.verify(...args),
  async read(reader, manifest) {
    const snapshot = await backups.read(reader, manifest)
    const { groupDefinitions, blockDefinitions, optionsDefinitions } = (snapshot?.payload ?? {}) as Partial<FieldsBackupPayload>
    const definitions = { group: groupDefinitions, block: blockDefinitions, optionsPage: optionsDefinitions }[kind]
    if (!(definitions as readonly { key: string }[] | undefined)?.some((definition) => definition.key === key)) throw new FieldsLifecycleError('backup-invalid', 'the backup is of another definition', 'key')
    return snapshot
  },
})

/** What a restore would bring back, and the `destinationCorpusHash` that `restoreFieldsBackup` needs. */
export function previewFieldsBackupRestore(
  db: FieldsDb, actor: Actor, input: FieldsBackupTarget & { manifest: FieldsBackupManifest }, options: FieldsDefinitionOptions & { backups: FieldsBackupStore },
): Promise<Omit<FieldsBackupRestoreResult, 'operationId'>> {
  const { kind, key, manifest } = input, context = contextOf(actor, options)
  return read(db, (d1) => {
    const preview = kind === 'group' ? groups.previewFieldGroupBackupRestoreD1 : kind === 'block' ? blocks.previewFieldBlockBackupRestoreD1 : groups.previewOptionsPageBackupRestoreD1
    return preview(d1, key, manifest.id, context, { ...options, readBackup: (reader: Pick<D1Client, 'execute'>) => options.backups.read(reader, manifest) })
  }, async (tx) => {
    await groups.assertMayRestoreDefinition(tx, kind, key, options, context)
    return groups.previewBackupRestoreOnPostgres(tx, manifest, context, backupsOf(input, options.backups), options)
  })
}

export function restoreFieldsBackup(
  db: FieldsDb, actor: Actor, input: FieldsBackupTarget & { manifest: FieldsBackupManifest; destinationCorpusHash: string; operationId: string },
  options: FieldsDefinitionChangeOptions & { backups: FieldsBackupStore },
): Promise<FieldsBackupRestoreResult> {
  const { kind, key, manifest, destinationCorpusHash, operationId } = input, { codeGroups, codeBlocks, codePages, backups } = options, context = contextOf(actor, options)
  return change(db, actor, { action: 'backup.restored', key, operationId }, options, (d1, told) => {
    const restore = kind === 'group' ? groups.prepareRestoreFieldGroupBackupD1 : kind === 'block' ? blocks.prepareRestoreFieldBlockBackupD1 : groups.prepareRestoreOptionsPageBackupD1
    return restore(d1, key, manifest.id, destinationCorpusHash, context, { codeGroups, codeBlocks, codePages, operationId, prepareAuthority: nothing, ...notedOnD1(told),
      readBackup: (reader: Pick<D1Client, 'execute'>) => backups.read(reader, manifest) })
  }, async (tx, told) => {
    await groups.assertMayRestoreDefinition(tx, kind, key, options, context)
    return groups.restoreFieldsBackup(tx, manifest, destinationCorpusHash, operationId, context, notedOnPostgres(told), backupsOf(input, backups), options)
  })
}
