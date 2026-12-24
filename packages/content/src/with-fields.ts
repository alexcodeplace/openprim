import { isD1Client } from '@openprim/db/locking'
import { together } from '@openprim/db/one-write'
import type { Actor } from '@openprim/util/actor'
import { sql } from 'drizzle-orm'
import { authorizeContentAction } from './authz.js'
import {
  changedSince, createEntry, getEntry, lockEntry, lockOperation, reading, restoreRevision, textIsHidden, textNotSeen, unavailable, updateEntry, withOneError,
  type ChangeOptions, type EntryContentOptions,
} from './entries.js'
import type { EntryFields, EntryParts, EntryPlace, EntryRecord } from './entry-parts.js'
import { ContentLifecycleError, readEntry, resolveExactTypeStatus } from './lifecycle.js'
import type { ContentEntry, ContentUpdatePatch, ContentWriteInput } from './model.js'
import type { Reader } from './one-write.js'
import type { ContentDb } from './query.js'
import { holdContentDefinitions } from './rows.js'

export type { EntryFields, EntryParts, EntryPartsChange, EntryPartsRestore, EntryPlace, EntryRecord } from './entry-parts.js'

/** An entry as an editor needs it. */
export interface LoadedEntry<Values = unknown, Blocks = unknown> {
  entry: ContentEntry
  /** The values of its fields. */
  fields: Values
  blocks: Blocks
  /** Give it to `saveEntry`, and it does not overwrite what somebody else saved in the meantime. */
  version: string
  /**
   * The entry has a password, and this person may change it but not read its text. So the body, fields and blocks are empty here.
   * `saveEntry` refuses to replace what they can't see: send only what they filled in. An empty text, field or list of blocks can be
   * filled in, and one that has something in it already is `text-hidden`.
   */
  textHidden?: true
}

export interface RestoredEntry<Values = unknown, Blocks = unknown> extends LoadedEntry<Values, Blocks> {
  /**
   * What did not come back, because this person may not change it. With `@openprim/fields` these are read-only fields, such as `about.rank`
   * or `roots.0.fieldGroups.teaser.rating`. It is only there when there are any.
   */
  kept?: readonly string[]
}

export interface EntryFieldsOptions<Values = unknown, Blocks = unknown> {
  /** What loads and saves fields and blocks, for example `recordFields(options)` of `@openprim/fields`. */
  fields: EntryParts<Values, Blocks>
  /** The type of record that the fields of entries are saved under. `content` when you leave it out. */
  recordType?: string
}

export interface SaveEntryOptions<Values = unknown, Blocks = unknown> extends EntryContentOptions, ChangeOptions, EntryFieldsOptions<Values, Blocks> {
  /** An id of yours for this change. The same call with the same id does nothing the second time. */
  operationId?: string
}

/** The `version` that `loadEntry` gave. When anything of the entry was saved since then, nothing is changed. */
export type ChangeEntryOptions<Values = unknown, Blocks = unknown> = SaveEntryOptions<Values, Blocks> & { version: string }

/** An entry with its fields and blocks, or `null` when there is none that this person may edit. */
export async function loadEntry<Values, Blocks>(db: ContentDb, actor: Actor, id: string, options: EntryFieldsOptions<Values, Blocks>): Promise<LoadedEntry<Values, Blocks> | null> {
  assertHasParts(options)
  const entry = await getEntry(db, actor, { id })
  if (!entry) return null
  try {
    await reading(db, id, (reader) => assertMayEdit(reader, actor, entry))
  } catch (error) {
    if (error instanceof ContentLifecycleError && error.code === 'access-denied') return null
    throw error
  }
  return withFields(db, actor, entry, options)
}

/**
 * Saves an entry together with its fields and blocks: all of it, or nothing. Pass `null` as the id for a new one. What it was until now is
 * kept as one version, and `restoreEntryVersion` brings it back. It needs the rights to change the entry, and those that
 * `options.fields` asks for, such as `fields.edit`. `onChange` is called once, for the entry.
 */
export async function saveEntry<Values, Blocks>(
  db: ContentDb, actor: Actor, id: string, input: ContentUpdatePatch & EntryFields<NoInfer<Values>, NoInfer<Blocks>>, options: ChangeEntryOptions<Values, Blocks>,
): Promise<LoadedEntry<Values, Blocks>>
export async function saveEntry<Values, Blocks>(
  db: ContentDb, actor: Actor, id: null, input: ContentWriteInput & EntryFields<NoInfer<Values>, NoInfer<Blocks>>, options: SaveEntryOptions<Values, Blocks>,
): Promise<LoadedEntry<Values, Blocks>>
export async function saveEntry<Values, Blocks>(
  db: ContentDb, actor: Actor, id: string | null, { fields, blocks, ...input }: (ContentWriteInput | ContentUpdatePatch) & EntryFields<Values, Blocks>,
  options: SaveEntryOptions<Values, Blocks> & { version?: string },
): Promise<LoadedEntry<Values, Blocks>> {
  assertHasParts(options)
  const { fields: parts, operationId } = options, given = { fields, blocks }, hasParts = fields !== undefined || blocks !== undefined
  const seen = id === null ? null : versionsOf(options.version), saving = { ...contentOptions(options), operationId }
  const revisionId = await idFor(operationId)

  const saved = await oneChange(db, parts, async (client) => {
    if (id === null || !seen) {
      // Of two calls with the same id at the same moment, the second one waits here, and then knows about the first.
      if (operationId !== undefined && !isD1Client(client)) await lockOperation(client as Reader, operationId)
      const repeated = await savedWith(client as Reader, operationId) !== undefined
      const entry = await createEntry(client, actor, input as ContentWriteInput, saving)
      await parts.save(client, actor, recordOf(entry.id, options), given, { operationId, repeated, where: placeOf(entry) })
      return entry
    }

    const { entry: before, done: repeated, hasVersions } = await startChange(client, actor, id, operationId), record = recordOf(id, options)
    if (!repeated && hasParts && await textIsHidden(client, actor, before)) {
      const filled = await parts.filled(client, actor, record, given, seen.parts)
      if (filled !== undefined) throw textNotSeen(filled)
    }
    const onlyParts = Object.keys(input).length === 0 && hasParts
    // Fields alone make a new version of the entry, too.
    const entry = onlyParts && repeated ? before
      : await updateEntry(client, actor, id, onlyParts ? { visibility: before.visibility } : input, { ...saving, version: seen.entry, revisionId })
    await parts.save(client, actor, record, given, { version: seen.parts, ...(hasVersions ? { keepAs: revisionId } : {}), operationId, repeated, where: placeOf(entry) })
    return entry
  })
  return withFields(db, actor, saved, options)
}

/**
 * Makes an entry with its fields and blocks what it was in this version of `listRevisions`. What it is now is kept as a version, so you can
 * go back. A version that was made without `saveEntry` has no fields, and then they stay as they are. With `@openprim/fields` and without
 * the right `fields.editReadOnly`, read-only fields keep the value that they have now, and `kept` names them.
 */
export async function restoreEntryVersion<Values, Blocks>(
  db: ContentDb, actor: Actor, id: string, revisionId: string, options: ChangeEntryOptions<Values, Blocks>,
): Promise<RestoredEntry<Values, Blocks>> {
  assertHasParts(options)
  const seen = versionsOf(options.version), { fields: parts, operationId } = options, keepAs = await idFor(operationId)

  const now = await oneChange(db, parts, async (client) => {
    const { done: repeated } = await startChange(client, actor, id, operationId)
    const entry = await restoreRevision(client, actor, id, revisionId, { ...contentOptions(options), operationId, version: seen.entry, revisionId: keepAs })
    const kept = await parts.restore(client, actor, recordOf(id, options), { from: revisionId, version: seen.parts, keepAs, operationId, repeated, where: placeOf(entry) })
    return { entry, kept }
  })
  return { ...await withFields(db, actor, now.entry, options), ...(now.kept.length > 0 ? { kept: now.kept } : {}) }
}

/** Whoever saves gets the same error, whether the entry, its fields or its blocks changed in the meantime. */
const oneChange = <T>(db: ContentDb, parts: Pick<EntryParts, 'problem'>, run: (client: ContentDb) => Promise<T>): Promise<T> => withOneError(async () => {
  try {
    return await together(db, run)
  } catch (error) {
    const problem = parts.problem(error)
    if (problem === 'changed') throw changedSince()
    if (problem === 'other-operation') throw new ContentLifecycleError('operation-conflict', 'operation id was already used for another change')
    throw error
  }
})

/** Options of the call until `fields` came. A type can't refuse one that comes with a spread, and then a check or a limit of the app would be gone. */
const MOVED = ['mayLink', 'media', 'fieldTypes', 'cloneResolver', 'codeBlocks', 'blockPolicy'] as const

/** For code without types, and for calls from before `fields` was an option. */
function assertHasParts(options: { fields: Pick<EntryParts, 'read'> } & { [Name in typeof MOVED[number]]?: unknown }): void {
  if (typeof options?.fields?.read !== 'function') {
    throw new TypeError('the option `fields` is missing. It loads and saves the fields of the entry, for example recordFields(options) of @openprim/fields')
  }
  const moved = MOVED.find((name) => options[name] !== undefined)
  if (moved) throw new TypeError(`the option \`${moved}\` does nothing here. Give it to what makes \`fields\`, for example recordFields({ ${moved} }) of @openprim/fields`)
}

/** On PostgreSQL, others wait from here on. D1 looks again in the batch. */
async function startChange(client: ContentDb, actor: Actor, id: string, operationId: string | undefined) {
  const reader = client as Reader
  if (!isD1Client(client)) {
    await holdContentDefinitions(reader)
    await lockEntry(reader, id)
  }
  const entry = await readEntry(reader, id)
  if (!entry) throw unavailable()
  const type = await assertMayEdit(reader, actor, entry)
  const saved = await savedWith(reader, operationId)
  if (saved && saved.entryId !== id) throw new ContentLifecycleError('operation-conflict', 'operation id was already used for another entry')
  return { entry, done: saved !== undefined, hasVersions: type.supports.includes('revisions') }
}

/** The change that has this id already. */
async function savedWith(reader: Reader, operationId: string | undefined): Promise<{ entryId: string | null } | undefined> {
  if (operationId === undefined) return undefined
  const [saved] = await reader.execute<{ entryId: string | null }>(sql`SELECT entry_id AS "entryId"
    FROM content_lifecycle_journal WHERE operation_id = ${operationId} AND state = 'committed'`)
  return saved
}

async function assertMayEdit(reader: Reader, actor: Actor, entry: ContentEntry) {
  const { type, status } = await resolveExactTypeStatus(reader, entry)
  authorizeContentAction({ actor, type, status, operation: 'edit', entry })
  return type
}

/** The same change has the same id for the version that it keeps, also when it is sent twice. */
async function idFor(operationId: string | undefined): Promise<string> {
  if (operationId === undefined) return crypto.randomUUID()
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`@openprim/content/fields ${operationId}`)))
  const hex = Array.from(hash.slice(0, 16), (byte) => byte.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

async function withFields<Values, Blocks>(db: ContentDb, actor: Actor, entry: ContentEntry, options: EntryFieldsOptions<Values, Blocks>): Promise<LoadedEntry<Values, Blocks>> {
  const { fields: parts } = options, { fields, blocks, version } = await parts.read(db, actor, recordOf(entry.id, options))
  const seen = { entry, version: `${entry.updatedAt.toISOString()} ${version}` }
  if (!await textIsHidden(db, actor, entry)) return { ...seen, fields, blocks }
  const { none } = parts
  return { ...seen, entry: { ...entry, body: '' }, fields: none.fields, blocks: none.blocks, textHidden: true }
}

/** What comes after the date is for whoever keeps the fields. */
function versionsOf(version: string | undefined): { entry: Date; parts: string } {
  const [at = '', ...parts] = version?.split(' ') ?? [], entry = new Date(at)
  if (parts.length === 0 || Number.isNaN(entry.getTime())) throw new ContentLifecycleError('validation', 'is not from loadEntry', 'version')
  return { entry, parts: parts.join(' ') }
}

const recordOf = (id: string, { recordType = 'content' }: { recordType?: string }): EntryRecord => ({ type: recordType, id })
const contentOptions = ({ sanitize, templates, mayAssign, mayUseMedia, onChange }: EntryContentOptions & ChangeOptions): EntryContentOptions & ChangeOptions =>
  ({ sanitize, templates, mayAssign, mayUseMedia, onChange })

function placeOf(entry: ContentEntry): EntryPlace {
  const taxonomy: Record<string, string[]> = {}
  for (const term of entry.terms) (taxonomy[term.taxonomy] ??= []).push(term.id, term.slug)
  return {
    subType: entry.type, status: entry.status, authorId: entry.author, taxonomy, surface: 'entry',
    template: entry.templateKey ?? undefined, parentId: entry.parentId ?? undefined, format: entry.format ?? undefined,
  }
}
