import { isD1Client } from '@openprim/db/locking'
import { together } from '@openprim/db/one-write'
import {
  captureFieldsRevision, EMPTY_BLOCK_DOCUMENT_VERSION, getBlockDocument, getValues, isFieldsLifecycleError, isFieldValuesChangedError, listFieldsRevisions,
  recordOptions, restoreFieldsRevision, saveBlocks, setValues,
  type BlockDocument, type FieldsDb, type GroupedValues, type RecordRef, type SaveBlocksOptions, type SetValuesOptions,
} from '@openprim/fields'
import { assertCan, type Actor } from '@openprim/util/actor'
import { sql } from 'drizzle-orm'
import { authorizeContentAction } from './authz.js'
import {
  changedSince, createEntry, getEntry, lockEntry, reading, restoreRevision, textIsHidden, textNotSeen, unavailable, updateEntry, withOneError, type ChangeOptions, type EntryContentOptions,
} from './entries.js'
import { ContentLifecycleError, readEntry, resolveExactTypeStatus } from './lifecycle.js'
import type { ContentEntry, ContentUpdatePatch, ContentWriteInput } from './model.js'
import type { Reader } from './one-write.js'
import type { ContentDb } from './query.js'
import { holdContentDefinitions } from './rows.js'

/** An entry as an editor needs it. */
export interface LoadedEntry {
  entry: ContentEntry
  /** The values of its fields, by group. */
  fields: GroupedValues
  blocks: BlockDocument
  /** Give it to `saveEntry`, and it does not overwrite what somebody else saved in the meantime. */
  version: string
  /**
   * The entry has a password, and this person may change it but not read its text. So the body, fields and blocks are empty here.
   * `saveEntry` refuses to replace what they can't see: send only what they filled in. An empty text, field or list of blocks can be
   * filled in, and one that has something in it already is `text-hidden`.
   */
  textHidden?: true
}

export interface RestoredEntry extends LoadedEntry {
  /**
   * The read-only fields that did not go back, because this person may not change them, such as `about.rank` or
   * `roots.0.fieldGroups.teaser.rating`. It is only there when there are any.
   */
  kept?: readonly string[]
}

export interface EntryFields {
  /** Values by group, as in `setValues`: a field that you leave out keeps its value, and `null` removes it. */
  fields?: GroupedValues
  /** All blocks of the entry. */
  blocks?: BlockDocument
}

/** What fields and blocks need, with the same names as in `setValues` and `saveBlocks` of `@openprim/fields`. */
export interface EntryFieldsOptions extends Omit<SaveBlocksOptions, 'sanitize' | 'onChange'> {
  /** The type of record that the fields of entries are saved under. `content` when you leave it out. */
  recordType?: string
}

export interface SaveEntryOptions extends EntryContentOptions, ChangeOptions, EntryFieldsOptions {
  /** An id of yours for this change. The same call with the same id does nothing the second time. */
  operationId?: string
}

/** The `version` that `loadEntry` gave. When anything of the entry was saved since then, nothing is changed. */
export type ChangeEntryOptions = SaveEntryOptions & { version: string }

/** An entry with its fields and blocks, or `null` when there is none that this person may edit. */
export async function loadEntry(db: ContentDb, actor: Actor, id: string, options: EntryFieldsOptions = {}): Promise<LoadedEntry | null> {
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
 * kept as one version, and `restoreEntryVersion` brings it back. It needs the rights to change the entry, and `fields.edit` when there are
 * fields or blocks. `onChange` is called once, for the entry.
 */
export async function saveEntry(db: ContentDb, actor: Actor, id: string, input: ContentUpdatePatch & EntryFields, options: ChangeEntryOptions): Promise<LoadedEntry>
export async function saveEntry(db: ContentDb, actor: Actor, id: null, input: ContentWriteInput & EntryFields, options: SaveEntryOptions): Promise<LoadedEntry>
export async function saveEntry(
  db: ContentDb, actor: Actor, id: string | null, { fields, blocks, ...input }: (ContentWriteInput | ContentUpdatePatch) & EntryFields,
  options: SaveEntryOptions & { version?: string },
): Promise<LoadedEntry> {
  const seen = id === null ? null : versionsOf(options.version), { operationId } = options, saving = { ...contentOptions(options), operationId }
  const revisionId = await idFor(operationId), part = (name: string) => operationId === undefined ? undefined : `${operationId} ${name}`

  const saved = await oneChange(db, async (client) => {
    const record = fieldsOf(client), rules = recordRules(options)
    let entry: ContentEntry, done: boolean
    if (id === null || !seen) {
      done = await savedWith(client as Reader, operationId) !== undefined
      entry = await createEntry(client, actor, input as ContentWriteInput, saving)
    } else {
      const before = await startChange(client, actor, id, operationId)
      done = before.done
      if (!done && (fields || blocks) && await textIsHidden(client, actor, before.entry)) await assertNothingHidden(record, actor, recordOf(id, options), { fields, blocks }, seen.fields, rules)
      const onlyFields = Object.keys(input).length === 0 && Boolean(fields ?? blocks)
      // Fields alone make a new version of the entry, too.
      entry = onlyFields && before.done ? before.entry
        : await updateEntry(client, actor, id, onlyFields ? { visibility: before.entry.visibility } : input, { ...saving, version: seen.entry, revisionId })
      if (!before.done && before.hasVersions) {
        const kept = { ref: recordOf(id, options), expectedVersion: seen.fields, operationId: crypto.randomUUID(), parentRevisionId: revisionId }
        await captureFieldsRevision(record, actor, kept, recordOptions(rules))
      } else if (!before.done && (await getValues(record, recordOf(id, options), rules)).version !== seen.fields) throw changedSince()
    }
    const ref = recordOf(entry.id, options), hasFields = fields !== undefined && Object.keys(fields).length > 0
    if (done) await assertSavedBefore(client as Reader, [hasFields && part('fields'), blocks && part('blocks')])
    if (fields && hasFields) await setValues(record, actor, ref, fields, { ...rules, version: seen?.fields, operationId: part('fields'), where: whereOf(entry) })
    if (blocks) {
      await saveBlocks(record, actor, { ref, document: blocks, version: seen?.blocks ?? EMPTY_BLOCK_DOCUMENT_VERSION, parentRevisionId: revisionId, operationId: part('blocks') },
        { ...rules, codeBlocks: options.codeBlocks, blockPolicy: options.blockPolicy })
    }
    return entry
  })
  return withFields(db, actor, saved, options)
}

/**
 * Makes an entry with its fields and blocks what it was in this version of `listRevisions`. What it is now is kept as a version, so you can
 * go back. A version that was made without `saveEntry` has no fields, and then they stay as they are. Without the right
 * `fields.editReadOnly`, read-only fields keep the value that they have now, and `kept` names them.
 */
export async function restoreEntryVersion(db: ContentDb, actor: Actor, id: string, revisionId: string, options: ChangeEntryOptions): Promise<RestoredEntry> {
  const seen = versionsOf(options.version), { operationId } = options, kept = await idFor(operationId)
  const restoring = await idFor(operationId === undefined ? undefined : restored(operationId))

  const now = await oneChange(db, async (client) => {
    const { done } = await startChange(client, actor, id, operationId)
    const entry = await restoreRevision(client, actor, id, revisionId, { ...contentOptions(options), operationId, version: seen.entry, revisionId: kept })
    if (done) {
      await assertSavedBefore(client as Reader, [operationId && restored(operationId)])
      return { entry, readOnly: await keptBefore(client as Reader, restoring) }
    }

    const record = fieldsOf(client), ref = recordOf(id, options), calling = recordOptions(recordRules(options))
    const { items: [then] } = await listFieldsRevisions(record, actor, { ref, limit: 1, parentRevisionId: revisionId }, calling)
    const command = { ref, expectedVersion: seen.fields, operationId: operationId === undefined ? crypto.randomUUID() : restored(operationId), parentRevisionId: kept }
    await captureFieldsRevision(record, actor, command, calling)
    if (!then) return { entry, readOnly: [] }
    assertCan(actor, 'fields.edit')
    // The restored fields are written down once more. That gets an id of its own, so that `kept` stays what was there before.
    const { kept: readOnly } = await restoreFieldsRevision(record, actor, { ...command, operationId: restoring, parentRevisionId: crypto.randomUUID(), revisionId: then.id }, calling)
    return { entry, readOnly }
  })
  return { ...await withFields(db, actor, now.entry, options), ...(now.readOnly.length > 0 ? { kept: now.readOnly } : {}) }
}

/** What the same call answered the first time. */
async function keptBefore(reader: Reader, operationId: string): Promise<readonly string[]> {
  const [saved] = await reader.execute<{ result: unknown }>(sql`SELECT result FROM fields_operation_receipts WHERE operation_id = ${operationId}`)
  const result = (typeof saved?.result === 'string' ? JSON.parse(saved.result) : saved?.result) as { kept?: readonly string[] } | undefined
  return result?.kept ?? []
}

/** By this, a repeated call knows that the fields came back too, and not only the entry with `restoreRevision`. */
const restored = (operationId: string) => `${operationId} restored`

/** Whoever saves gets the same error, whether the entry, its fields or its blocks changed in the meantime. */
const oneChange = <T>(db: ContentDb, run: (client: ContentDb) => Promise<T>): Promise<T> => withOneError(async () => {
  try {
    return await together(db, run)
  } catch (error) {
    if (isFieldValuesChangedError(error) || (isFieldsLifecycleError(error) && error.code === 'stale-version')) throw changedSince()
    throw error
  }
})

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

/** A repeated change has the same parts as the first time. Fields or blocks that were not in it would be saved without a version. */
async function assertSavedBefore(reader: Reader, parts: readonly (string | false | undefined)[]): Promise<void> {
  for (const operationId of parts) {
    if (!operationId) continue
    const rows = await reader.execute(sql`SELECT operation_id FROM fields_operation_receipts WHERE operation_id = ${operationId}`)
    if (rows.length === 0) throw new ContentLifecycleError('operation-conflict', 'operation id was already used for another change')
  }
}

/** A field is saved whole, and `blocks` are all blocks. So whoever can't see them may only fill in what is empty. */
async function assertNothingHidden(
  record: FieldsDb, actor: Actor, ref: RecordRef, { fields = {}, blocks }: EntryFields, version: string, rules: ReturnType<typeof recordRules>,
): Promise<void> {
  assertCan(actor, 'fields.edit')
  const stored = await getValues(record, ref, rules)
  if (stored.version !== version) throw changedSince()
  for (const [group, given] of Object.entries(fields)) {
    for (const [field, value] of Object.entries(given)) {
      const there = stored.values[group]?.[field]
      if (value !== undefined && there !== undefined && there !== '') throw textNotSeen(`${group}.${field}`)
    }
  }
  if (blocks && (await getBlockDocument(record, actor, { ref }, recordOptions(rules)))?.document.roots.length) throw textNotSeen('blocks')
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

async function withFields(db: ContentDb, actor: Actor, entry: ContentEntry, options: EntryFieldsOptions): Promise<LoadedEntry> {
  const record = fieldsOf(db), ref = recordOf(entry.id, options), rules = recordRules(options)
  const { values, version } = await getValues(record, ref, rules)
  const current = await getBlockDocument(record, actor, { ref }, recordOptions(rules)), empty: BlockDocument = { version: 1, roots: [] }
  const seen = { entry, version: [entry.updatedAt.toISOString(), version, current?.version ?? EMPTY_BLOCK_DOCUMENT_VERSION].join(' ') }
  return await textIsHidden(db, actor, entry) ? { ...seen, entry: { ...entry, body: '' }, fields: {}, blocks: empty, textHidden: true } : { ...seen, fields: values, blocks: current?.document ?? empty }
}

function versionsOf(version: string | undefined): { entry: Date; fields: string; blocks: string } {
  const [at = '', fields, blocks] = version?.split(' ') ?? [], entry = new Date(at)
  if (!fields || !blocks || Number.isNaN(entry.getTime())) throw new ContentLifecycleError('validation', 'is not from loadEntry', 'version')
  return { entry, fields, blocks }
}

/** Both packages have their tables in the same database. */
const fieldsOf = (db: ContentDb) => db as unknown as FieldsDb
const recordOf = (id: string, { recordType = 'content' }: EntryFieldsOptions): RecordRef => ({ type: recordType, id })
const contentOptions = ({ sanitize, templates, mayAssign, mayUseMedia, onChange }: SaveEntryOptions): EntryContentOptions & ChangeOptions =>
  ({ sanitize, templates, mayAssign, mayUseMedia, onChange })
const recordRules = ({ sanitize, mayLink, media, fieldTypes, cloneResolver }: EntryFieldsOptions & Partial<Pick<SaveEntryOptions, 'sanitize'>>) =>
  ({ sanitize, mayLink, media, fieldTypes, cloneResolver })

/** Everything that the location of a group can ask about an entry. */
function whereOf(entry: ContentEntry): NonNullable<SetValuesOptions['where']> {
  const taxonomy: Record<string, string[]> = {}
  for (const term of entry.terms) (taxonomy[term.taxonomy] ??= []).push(term.id, term.slug)
  return {
    subType: entry.type, status: entry.status, authorId: entry.author, taxonomy, surface: 'entry',
    template: entry.templateKey ?? undefined, parentId: entry.parentId ?? undefined, format: entry.format ?? undefined,
  }
}
