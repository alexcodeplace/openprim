import { isD1Client, lock } from '@openprim/db/locking'
import { batchOnce, changedMeanwhile, writeOnce } from '@openprim/db/one-write'
import { isD1BatchError, type D1BatchItem, type D1Client } from '@openprim/db/d1'
import { sql, type SQLWrapper } from 'drizzle-orm'
import type { Actor } from '@openprim/util/actor'
import { authorizeContentAction, ContentAuthorizationError, visitor, type ContentAuthorizationOperation } from './authz.js'
import { ContentHierarchyError, preparePermanentContentDelete, preparePermanentContentDeleteD1 } from './hierarchy.js'
import {
  applyPermanentContentDelete, assertD1EntryBound, ContentLifecycleError, createContentEntry, hidesText, nonEmptyString, prepareApplyPermanentContentDeleteD1, prepareContentCommandD1,
  prepareCreateContentEntryD1, prepareRestoreContentRevisionD1, readEntriesById, readEntry, resolveExactTypeStatus, restoreContent, restoreContentRevision,
  setContentDate, transitionContent, trashContent, updateContentEntry, getContentRevision, listContentRevisions, planContentAutosave, readContentAutosave,
  type ContentAutosave, type ContentEntryTransitionInput, type ContentHooks, type ContentWriteDependencies,
} from './lifecycle.js'
import { UUID_RE, type ContentEntry, type ContentMediaRef, type ContentPasswordAdapter, type ContentRevision, type ContentTemplateRegistry, type ContentUpdatePatch, type ContentWriteInput, type Sanitize } from './model.js'
import { inTransaction, type Reader } from './one-write.js'
import { ContentQueryError, readEntries, type ContentDb, type ContentListQuery } from './query.js'
import { resolveContentTypes } from './registry.js'
import { finishedImport, holdContentDefinitions, readRows } from './rows.js'
import type { ContentSchema, ContentTransaction } from './schema.js'
import { resolveContentStatuses, type ResolvedContentStatus } from './status.js'

export interface ContentChange {
  readonly action:
    | 'entry.created' | 'entry.updated' | 'entry.removed'
    | 'entry.published' | 'entry.scheduled' | 'entry.unpublished' | 'entry.trashed' | 'entry.restored'
  /** The content type, for example `post`. */
  readonly type: string
  readonly id: string
  /** `null` when `publishDue` did it. */
  readonly userId: string | null
  readonly at: Date
  readonly before: ContentEntry | null
  readonly after: ContentEntry | null
}

export interface ChangeOptions {
  /**
   * Returns queries of yours, for example for an audit log. They are saved together with the change, or not at all. It is asked before
   * anything is saved, and on D1 once more when somebody else was faster. So do nothing else in it.
   */
  onChange?(change: ContentChange): readonly SQLWrapper[]
}

export interface EntryChangeOptions extends ChangeOptions {
  /** The `updatedAt` of the entry that you read. When somebody saved it since then, nothing is changed. */
  version?: Date
  /** An id of yours for this change. The same call with the same id does nothing the second time. */
  operationId?: string
}

export interface EntryRevisionOptions {
  /** A UUID of yours for the version that is kept of the entry as it was, so that you can keep something else with it. */
  revisionId?: string
}

export interface EntryContentOptions {
  /** Cleans HTML. It gets the text of the entry before it is saved. */
  sanitize: Sanitize
  /** The templates that an entry can choose. */
  templates?: ContentTemplateRegistry
  /** Whether the entry may go to this person. Needed when somebody else becomes the author. */
  mayAssign?(userId: string): boolean | Promise<boolean>
  /** Whether this picture is there and may be used. Needed when you set `featuredMedia`. */
  mayUseMedia?(media: ContentMediaRef): boolean | Promise<boolean>
}

/** Saves a new entry as a draft. */
export async function createEntry(db: ContentDb, actor: Actor, input: ContentWriteInput, options: EntryContentOptions & Omit<EntryChangeOptions, 'version'>): Promise<ContentEntry> {
  const deps = writeDependencies(options, { isNew: true })
  const command = { ...input, operationId: options.operationId ?? crypto.randomUUID() }
  return write(db, actor, options, {
    postgres: async (tx, hooks) => {
      // Of two calls with the same id at the same moment, the second one waits here and then finds what the first one saved.
      if (options.operationId) await lockOperation(tx, options.operationId)
      return createContentEntry(tx, command, actor, { ...deps, hooks })
    },
    d1: async (client, batch) => {
      const { items, result } = await prepareCreateContentEntryD1(client, command, actor, { ...deps, ...batch, prepareAuthority: () => [checkedBefore(client)] })
      assertD1EntryBound(result.entry)
      return { items, result: result.entry }
    },
  })
}

/** Changes the fields that are in `patch`. The rest stays. Whoever may not see the text of an entry with a password can't replace it. */
export async function updateEntry(db: ContentDb, actor: Actor, id: string, patch: ContentUpdatePatch, options: EntryContentOptions & EntryChangeOptions & EntryRevisionOptions): Promise<ContentEntry> {
  const deps = { ...writeDependencies(options), revisionId: revisionIdOf(options) }
  const command = { patch, expectedUpdatedAt: options.version, operationId: options.operationId ?? crypto.randomUUID() }
  return shownTo(db, actor, await write(db, actor, options, {
    postgres: async (tx, hooks) => {
      await lockEntry(tx, id)
      const before = patch?.body === undefined ? undefined : await readEntry(tx, id)
      const entry = await updateContentEntry(tx, id, command, actor, { ...deps, hooks })
      await assertTextSeen(tx, actor, before, entry)
      return entry
    },
    d1: async (client, batch) => {
      const before = patch?.body === undefined ? undefined : await readEntry(client, id)
      const { items, result } = await prepareContentCommandD1(client, id, command, actor, { ...deps, ...batch, prepareAuthority: () => [checkedBefore(client)] })
      await assertTextSeen(client, actor, before, result.entry)
      return { items, result: result.entry }
    },
  }))
}

/** Makes the entry public now, or as if since `at`. An entry that is published already stays as it is. */
export async function publish(db: ContentDb, actor: Actor, id: string, { at, ...options }: EntryChangeOptions & { at?: Date } = {}): Promise<ContentEntry> {
  if (at && at.getTime() > Date.now()) throw new ContentLifecycleError('validation', 'is in the future, use schedule', 'at')
  return changeStatus(db, actor, id, 'published', { ...options, at })
}

/** Publishes the entry later. Your timer calls `publishDue`. */
export function schedule(db: ContentDb, actor: Actor, id: string, at: Date, options: EntryChangeOptions = {}): Promise<ContentEntry> {
  return changeStatus(db, actor, id, 'scheduled', { ...options, at })
}

/** Turns a published or scheduled entry into a draft again. */
export function unpublish(db: ContentDb, actor: Actor, id: string, options: EntryChangeOptions = {}): Promise<ContentEntry> {
  return changeStatus(db, actor, id, 'draft', { ...options, only: isLive, right: 'publish' })
}

export function trash(db: ContentDb, actor: Actor, id: string, options: EntryChangeOptions = {}): Promise<ContentEntry> {
  return changeStatus(db, actor, id, 'trashed', options)
}

/** Takes an entry out of the trash. It is a draft then. */
export function restore(db: ContentDb, actor: Actor, id: string, options: EntryChangeOptions = {}): Promise<ContentEntry> {
  return changeStatus(db, actor, id, 'draft', { ...options, only: ({ key }) => key === 'trashed' })
}

/** For statuses of your own, such as `review`. */
export function setStatus(db: ContentDb, actor: Actor, id: string, status: string, options: EntryChangeOptions = {}): Promise<ContentEntry> {
  return changeStatus(db, actor, id, status, options)
}

/** Deletes the entry and its history. Entries below it move up to its parent. */
export async function remove(db: ContentDb, actor: Actor, id: string, options: EntryChangeOptions = {}): Promise<void> {
  const operationId = options.operationId ?? crypto.randomUUID()
  const removedBefore = async (reader: Reader) => options.operationId !== undefined
    && (await readRows(reader, sql`SELECT 1 AS found FROM content_tombstones WHERE operation_id = ${operationId} AND entry_id = ${id}`)).length > 0
  const selected = async (reader: Reader) => {
    const [row] = await readRows<{ updatedAt: string | Date }>(reader, sql`SELECT updated_at AS "updatedAt" FROM content_entries WHERE id = ${id} AND ${finishedImport('content_entries')}`)
    if (!row) throw unavailable()
    const expectedUpdatedAt = new Date(row.updatedAt)
    if (options.version && options.version.getTime() !== expectedUpdatedAt.getTime()) throw changedSince()
    return [{ id, expectedUpdatedAt }]
  }
  await write(db, actor, options, {
    postgres: async (tx, hooks) => {
      await lockEntry(tx, id)
      if (await removedBefore(tx)) return
      await applyPermanentContentDelete(tx, await preparePermanentContentDelete(tx, await selected(tx), actor), operationId, actor, { hooks })
    },
    d1: async (client, batch) => {
      if (await removedBefore(client)) return { items: [], result: undefined }
      const plan = await preparePermanentContentDeleteD1(client, await selected(client), actor)
      return { items: (await prepareApplyPermanentContentDeleteD1(client, plan, operationId, actor, batch)).items, result: undefined }
    },
  })
}

const DUE_AT_ONCE = 50

/** Publishes what is due. Call it from a timer. It returns how many entries went live, at most 50 in one call. */
export async function publishDue(db: ContentDb, { now = new Date(), onChange }: ChangeOptions & { now?: Date } = {}): Promise<number> {
  const at = now.toISOString()
  const isDue = isD1Client(db) ? sql`julianday(published_at) <= julianday(${at})` : sql`published_at <= ${at}`
  const due = sql`status = 'scheduled' AND ${isDue} AND deleted_at IS NULL AND ${finishedImport('content_entries')}`
  const read = async (reader: Reader, lock = sql.empty()) => {
    const rows = await readRows<{ id: string }>(reader, sql`SELECT id FROM content_entries WHERE ${due} ORDER BY published_at, id LIMIT ${DUE_AT_ONCE} ${lock}`)
    if (rows.length === 0) return { rows, writes: [] }
    const status = (await resolveContentStatuses(reader)).find(({ key }) => key === 'published')
    if (!status?.active) throw new ContentLifecycleError('integrity', 'the status published is not registered')
    const writes: SQLWrapper[] = [sql`UPDATE content_entries SET status = ${status.key}, updated_at = ${at},
      status_definition_revision = (SELECT current_revision FROM content_status_definitions WHERE key = ${status.key})
      WHERE ${due} AND id IN (${sql.join(rows.map((row) => sql`${row.id}`), sql`, `)})`]
    if (onChange) {
      for (const before of await readEntriesById(reader, rows.map(({ id }) => id))) {
        writes.push(...onChange(changeOf(before, { ...before, status: status.key, statusDefinitionRevision: status.revision, updatedAt: now }, null)))
      }
    }
    return { rows, writes }
  }
  if (isD1Client(db)) {
    const { rows, writes: [update, ...more] } = await read(db)
    if (!update) return 0
    // Another run or an editor can be faster. Then nothing happens here, and the next run finds what is left.
    const stillDue = sql`SELECT CASE WHEN (SELECT COUNT(*) FROM content_entries WHERE ${due} AND id IN (SELECT value FROM json_each(${JSON.stringify(rows.map(({ id }) => id))})))
      = ${rows.length} THEN 1 ELSE json_extract('not-json', '$') END AS ok`
    try {
      await db.batch([db.prepare(stillDue), db.prepare(update), ...more.map((query) => db.prepare(query))])
      return rows.length
    } catch (error) {
      if (changedMeanwhile(error)) return 0
      throw error
    }
  }
  return inTransaction(db, async (tx) => {
    await holdContentDefinitions(tx)
    const { rows, writes } = await read(tx, sql`FOR UPDATE SKIP LOCKED`)
    for (const query of writes) await tx.execute(query)
    return rows.length
  })
}

/**
 * One entry, or `null` when it is not there or not for this person. Pass `null` as the actor for a visitor. The text of an entry
 * with a password is empty, see `openEntry`.
 */
export async function getEntry(db: ContentDb, actor: Actor | null, where: { id: string } | { type: string; slug: string }): Promise<ContentEntry | null> {
  const context = await readContext(db, actor)
  if ('id' in where ? !UUID_RE.test(where.id) : !where.slug?.trim() || where.slug.length > 256 || !context.types.some(({ key }) => key === where.type)) return null
  const query = 'id' in where ? { includeIds: [where.id] } : { types: [where.type], slugs: [where.slug] }
  return (await readEntries(db, query, { offset: 0, limit: 1 }, context)).items[0] ?? null
}

export interface EntryQuery extends ContentListQuery {
  /** At most 200. 20 when you leave it out. */
  limit?: number
  /** The `nextCursor` of the page before. */
  cursor?: string | null
  /** Instead of a cursor, for numbered pages. The first one is 1. */
  page?: number
  /** Also counts all entries that fit. */
  withTotal?: boolean
  /** Also counts them for each status, as if `statuses` was not set. */
  withStatusCounts?: boolean
}

export interface EntryList {
  readonly items: readonly ContentEntry[]
  readonly nextCursor: string | null
  readonly total?: number
  readonly statusCounts?: Readonly<Record<string, number>>
}

/**
 * The entries that this person may read, the newest first. Pass `null` as the actor for a public list. What is in the trash comes
 * only when you ask for that status. `search` finds entries that have every word.
 */
export async function listEntries(db: ContentDb, actor: Actor | null, query: EntryQuery = {}): Promise<EntryList> {
  const { limit = 20, cursor, page = 1, withTotal, withStatusCounts, ...filters } = query
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new ContentQueryError('validation', 'must be 1 to 200', 'limit')
  if (!Number.isSafeInteger(page) || page < 1 || (page - 1) * limit > 999_999_999) throw new ContentQueryError('validation', 'must be 1 or more, and not that many', 'page')
  if (cursor != null && !/^\d{1,9}$/.test(cursor)) throw new ContentQueryError('validation', 'is not from this list', 'cursor')
  const context = await readContext(db, actor)
  const offset = cursor == null ? (page - 1) * limit : Number(cursor)
  const statuses = filters.statuses ?? context.statuses.filter(({ internal }) => !internal).map(({ key }) => key)
  const { hasMore, ...result } = await readEntries(db, { orderBy: 'publishedAt', ...filters, statuses }, { offset, limit }, context, { withTotal, withStatusCounts })
  return { ...result, nextCursor: hasMore ? String(offset + limit) : null }
}

export async function readContext(db: ContentDb, actor: Actor | null) {
  const [types, statuses] = [await resolveContentTypes(db), await resolveContentStatuses(db)]
  if ((types.length === 0 || statuses.length === 0) && (await readRows(db, sql`SELECT 1 AS found FROM content_entries WHERE ${finishedImport('content_entries')} LIMIT 1`)).length > 0) {
    throw new ContentLifecycleError('integrity', 'there are entries, but no content types yet. Call registerContentTypes(db, types) when the app starts, and moveOldContent(db, { types }) once for the entries of an earlier version')
  }
  return { actor: actor ?? visitor, types, statuses }
}

export interface EntryPasswordOptions extends Omit<EntryChangeOptions, 'operationId'> {
  passwords: ContentPasswordAdapter
}

/**
 * Visitors need this password for the text of the entry. `null` takes it away. Whoever may edit the entry can give it its first password.
 * After that, only somebody with `readProtected` can change it or take it away.
 */
export async function setEntryPassword(db: ContentDb, actor: Actor, id: string, password: string | null, { passwords, version, onChange }: EntryPasswordOptions): Promise<ContentEntry> {
  const hashed = password === null ? null : await passwords.hash(nonEmptyString(password, 'password', 4096))
  return shownTo(db, actor, await withOneError(() => writeOnce(db, { lock: `@openprim/content:entry ${id}` }, async (reader) => {
    if (!isD1Client(db)) await lockEntry(reader, id)
    const before = await readEntry(reader, id)
    if (!before) throw unavailable()
    const { type, status } = await resolveExactTypeStatus(reader, before)
    authorizeContentAction({ actor, type, status, operation: 'edit', entry: before })
    if (hidesText(actor, type, before)) throw unavailable()
    if (version && version.getTime() !== before.updatedAt.getTime()) throw changedSince()
    const [current] = await readRows<{ version: string }>(reader, sql`SELECT credential_version AS version FROM content_password_credentials WHERE entry_id = ${id}`)
    if (hashed && current?.version === hashed.version) throw new ContentLifecycleError('integrity', 'every new password needs a version of its own, or the proof of the old one still opens the entry')
    const updatedAt = new Date(Math.max(Date.now(), before.updatedAt.getTime() + 1)), at = updatedAt.toISOString()
    const after: ContentEntry = { ...before, passwordProtected: hashed !== null, updatedAt, lastEditedBy: actor.userId }
    return {
      result: after,
      checks: [sql`EXISTS (SELECT 1 FROM content_entries WHERE id = ${id} AND updated_at = ${before.updatedAt.toISOString()})`],
      writes: [
        hashed === null ? sql`DELETE FROM content_password_credentials WHERE entry_id = ${id}`
          : sql`INSERT INTO content_password_credentials (entry_id, credential_version, credential, created_at, updated_at)
            VALUES (${id}, ${hashed.version}, ${hashed.credential}, ${at}, ${at})
            ON CONFLICT (entry_id) DO UPDATE SET credential_version = excluded.credential_version, credential = excluded.credential, updated_at = excluded.updated_at`,
        sql`UPDATE content_entries SET updated_at = ${at}, last_edited_by = ${actor.userId} WHERE id = ${id}`,
        ...onChange?.(changeOf(before, after, actor.userId)) ?? [],
      ],
    }
  })))
}

/**
 * An entry with a password, for somebody who knows it, or `null`. Give the `proof` to the browser, for example in a cookie. With it,
 * the entry opens again without the password, until that changes.
 */
export async function openEntry(
  db: ContentDb, actor: Actor | null, where: Parameters<typeof getEntry>[2], { passwords, password, proof }: { passwords: ContentPasswordAdapter; password?: string; proof?: string },
): Promise<{ entry: ContentEntry; proof: string | null } | null> {
  const entry = await getEntry(db, actor, where)
  if (!entry?.passwordProtected) return entry && { entry, proof: null }
  const [row] = await readRows<{ version: string; credential: string; body: string }>(db, sql`SELECT c.credential_version AS version, c.credential, e.body
    FROM content_password_credentials c JOIN content_entries e ON e.id = c.entry_id WHERE c.entry_id = ${entry.id}`)
  if (!row) return null
  const known = proof ? await passwords.verifyProof(entry.id, row.version, proof) : false
  if (!known && !(password && await passwords.verify(password, row.credential))) return null
  return { entry: { ...entry, body: row.body }, proof: known ? proof! : await passwords.issueProof(entry.id, row.version) }
}

/**
 * What an entry was before each change, the newest first. When it has a password and this person has no `readProtected`, the texts are
 * empty and `textHidden` is set.
 */
export async function listRevisions(db: ContentDb, actor: Actor, id: string, { limit, cursor }: { limit?: number; cursor?: string | null } = {}): Promise<{ items: readonly ContentRevision[]; nextCursor: string | null }> {
  const { items, nextCursor } = await reading(db, id, (reader) => listContentRevisions(reader, id, actor, { limit, ...(cursor == null ? {} : { before: Number(cursor) }) }))
  return { items, nextCursor: nextCursor === null ? null : String(nextCursor) }
}

export function getRevision(db: ContentDb, actor: Actor, id: string, revisionId: string): Promise<ContentRevision> {
  return reading(db, id, (reader) => {
    if (!isId(db, revisionId)) throw unavailable()
    return getContentRevision(reader, id, revisionId, actor)
  })
}

/**
 * Makes the entry what it was in this revision. What it is now becomes a revision, so you can go back. Whoever may not read a protected
 * text can do it too, and gets the entry back without it.
 */
export async function restoreRevision(db: ContentDb, actor: Actor, id: string, revisionId: string, options: EntryContentOptions & EntryChangeOptions & EntryRevisionOptions): Promise<ContentEntry> {
  if (!isId(db, revisionId)) throw unavailable()
  const deps = { ...writeDependencies(options), revisionId: revisionIdOf(options) }
  const command = { expectedUpdatedAt: options.version, operationId: options.operationId ?? crypto.randomUUID() }
  return shownTo(db, actor, await write(db, actor, options, {
    postgres: async (tx, hooks) => {
      await lockEntry(tx, id)
      return restoreContentRevision(tx, id, revisionId, command, actor, { ...deps, hooks })
    },
    d1: async (client, batch) => {
      const { items, result } = await prepareRestoreContentRevisionD1(client, id, revisionId, command, actor, { ...deps, ...batch, prepareAuthority: () => [checkedBefore(client)] })
      return { items, result: result.entry }
    },
  }))
}

export const reading = <T>(db: ContentDb, id: string, read: (reader: Reader) => Promise<T>): Promise<T> => withOneError(async () => {
  if (!isId(db, id)) throw unavailable()
  return isD1Client(db) ? read(db) : inTransaction(db, read)
})

interface Step {
  readonly date?: Date
  readonly action?: 'trash' | 'restore'
  readonly transition?: ContentEntryTransitionInput
}

interface StatusChange extends EntryChangeOptions {
  at?: Date
  /** Entries in another status stay as they are. */
  only?(status: ResolvedContentStatus): boolean
  right?: ContentAuthorizationOperation
}

const isLive = ({ published, transitionInput }: ResolvedContentStatus) => published || transitionInput !== 'none'

async function changeStatus(db: ContentDb, actor: Actor, id: string, to: string, { at, only, right, ...options }: StatusChange): Promise<ContentEntry> {
  const command = { expectedUpdatedAt: options.version, operationId: options.operationId ?? crypto.randomUUID() }
  /** What has to happen to this entry, or nothing. */
  const decide = async (reader: Reader) => {
    const before = await readEntry(reader, id)
    if (!before) throw unavailable()
    const [types, statuses] = [await resolveContentTypes(reader), await resolveContentStatuses(reader)]
    const { type, status } = await resolveExactTypeStatus(reader, before)
    const target = statuses.find(({ key }) => key === to)
    if (!target) throw new ContentLifecycleError('validation', 'is not registered', 'status')
    const publishes = isLive(status) || isLive(target)
    try {
      authorizeContentAction({ actor, type, status, operation: right ?? (to === 'trashed' ? 'delete' : publishes ? 'publish' : 'edit'), entry: before })
    } catch {
      throw unavailable()
    }
    const same = before.status === to
    const step: Step | undefined = (only && !only(status)) || (same && (!at || before.publishedAt?.getTime() === at.getTime())) ? undefined
      : same ? { date: at }
      : to === 'trashed' ? { action: 'trash' }
      : before.status === 'trashed' && to === 'draft' ? { action: 'restore' }
      : { transition: transitionTo(target, at) }
    const capability = publishes ? 'publish' as const : before.author === actor.userId ? 'editOwn' as const : 'editOthers' as const
    return { before, step, types, statuses, rules: [{ from: '*', to, capability }] }
  }
  return shownTo(db, actor, await write(db, actor, options, {
    postgres: async (tx, hooks) => {
      await lockEntry(tx, id)
      const { before, step, ...deps } = await decide(tx)
      if (!step) return before
      if (step.date) return setContentDate(tx, id, { ...command, date: step.date }, actor, { hooks })
      if (step.action) return (step.action === 'trash' ? trashContent : restoreContent)(tx, id, command, actor, { ...deps, hooks })
      return transitionContent(tx, id, { ...command, ...step.transition! }, actor, { ...deps, hooks })
    },
    d1: async (client, batch) => {
      const { before, step, rules } = await decide(client)
      if (!step) return { items: [], result: before }
      const { items, result } = await prepareContentCommandD1(client, id, { ...command, ...step }, actor, { ...batch, rules, sanitize: (html) => html })
      return { items, result: result.entry }
    },
  }))
}

/** The text of an entry with a password is only for who may read it, as in a list. */
export async function textIsHidden(db: Parameters<typeof resolveContentTypes>[0], actor: Actor, entry: ContentEntry): Promise<boolean> {
  if (!entry.passwordProtected) return false
  const type = (await resolveContentTypes(db)).find(({ key }) => key === entry.type)
  return !type || hidesText(actor, type, entry)
}

/** Nobody replaces a text that they may not see. The same call a second time changes nothing, so then it is fine. */
async function assertTextSeen(reader: Reader, actor: Actor, before: ContentEntry | undefined, after: ContentEntry): Promise<void> {
  if (!before?.body || after.updatedAt.getTime() === before.updatedAt.getTime()) return
  if (await textIsHidden(reader, actor, before)) throw textNotSeen('body')
}
export const textNotSeen = (field: string) => new ContentLifecycleError('text-hidden', 'has something in it that you may not see, because the entry has a password. Leave it out, and it stays as it is', field)

/** So whoever changes it without that right gets it back without its text. */
const shownTo = async (db: ContentDb, actor: Actor, entry: ContentEntry): Promise<ContentEntry> => await textIsHidden(db, actor, entry) ? { ...entry, body: '' } : entry

function transitionTo({ key, transitionInput }: ResolvedContentStatus, at: Date | undefined): ContentEntryTransitionInput {
  return { to: key, ...(at && transitionInput === 'scheduleAt' ? { scheduleAt: at } : {}), ...(at && transitionInput === 'publishedAt' ? { publishedAt: at } : {}) }
}

type Batch = { readonly hooks: ContentHooks; prepareEffects(): readonly D1BatchItem[] }
interface Write<T> {
  postgres(tx: ContentTransaction, hooks: ContentHooks): Promise<T>
  d1(db: D1Client<ContentSchema>, batch: Batch): Promise<{ items: readonly D1BatchItem[]; result: T }>
}

/** One transaction on PostgreSQL. D1 has none: there it is one batch that checks what was read, and starts again when that changed. */
function write<T>(db: ContentDb, actor: Actor, { onChange }: ChangeOptions, { postgres, d1 }: Write<T>): Promise<T> {
  const listen = () => {
    const queries: SQLWrapper[] = []
    const hooks: ContentHooks = onChange
      ? { beforeCommit: ({ before, proposed }) => { queries.push(...onChange(changeOf(before, proposed, actor.userId))) } }
      : {}
    return { hooks, queries }
  }
  return withOneError(async () => {
    if (!isD1Client(db)) {
      return inTransaction(db, async (tx) => {
        await holdContentDefinitions(tx)
        const { hooks, queries } = listen()
        const result = await postgres(tx, hooks)
        for (const query of queries) await tx.execute(query)
        return result
      })
    }
    return batchOnce(db, () => {
      const { hooks, queries } = listen()
      return d1(db, { hooks, prepareEffects: () => queries.map((query) => db.prepare(query)) })
    })
  })
}

export interface AutosaveOptions extends EntryContentOptions, Pick<EntryChangeOptions, 'operationId'> {
  /** The id of the version in `listRevisions` that the text was made from, to compare it later. */
  parentRevisionId?: string
}

/** Keeps what somebody is writing, without changing the entry. To use it, give its `snapshot` to `updateEntry`. */
export async function createAutosave(db: ContentDb, actor: Actor, id: string, patch: ContentUpdatePatch, options: AutosaveOptions): Promise<ContentAutosave> {
  const input = { snapshot: patch, parentRevisionId: options.parentRevisionId, operationId: options.operationId ?? crypto.randomUUID() }
  return withOneError(async () => {
    if (!isId(db, id)) throw unavailable()
    return writeOnce(db, { lock: `@openprim/content:entry ${id}` }, (reader) => planContentAutosave(reader, id, input, actor, writeDependencies(options)))
  })
}

/** The newest one of the entry, or the one with this id, or `null`. */
export function getAutosave(db: ContentDb, actor: Actor, id: string, autosaveId?: string): Promise<ContentAutosave | null> {
  return reading(db, id, async (reader) => autosaveId === undefined || isId(db, autosaveId) ? readContentAutosave(reader, id, autosaveId, actor) : null)
}

/** Whatever is wrong, a call throws a ContentLifecycleError. */
/** What a change ends with when it can't be saved. On D1 the batch says it, and `together` runs that at its end. */
export async function withOneError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof ContentAuthorizationError) throw unavailable()
    if (isD1BatchError(error) && error.detail.includes('content_entries.slug')) throw new ContentLifecycleError('conflict', 'slug already exists for this content type', 'slug')
    if (changedMeanwhile(error)) throw changedSince() // D1, after every attempt
    if (!(error instanceof ContentHierarchyError)) throw error
    if (error.code === 'access-denied') throw unavailable()
    if (error.code === 'stale-plan') throw changedSince()
    throw new ContentLifecycleError('validation', error.detail, 'parentId')
  }
}

/** PostgreSQL has a type for ids, and a query with anything else fails. On D1 they are text. */
const isId = (db: ContentDb, id: string) => isD1Client(db) || UUID_RE.test(id)
const checkedBefore = (db: D1Client<ContentSchema>) => db.prepare(sql`SELECT 1 AS ok`)
export const unavailable = () => new ContentLifecycleError('access-denied', 'content is unavailable')
export const changedSince = () => new ContentLifecycleError('stale-version', 'content changed after caller read it')

function revisionIdOf({ revisionId }: EntryRevisionOptions): string | undefined {
  if (revisionId !== undefined && !UUID_RE.test(revisionId)) throw new ContentLifecycleError('validation', 'must be a UUID', 'revisionId')
  return revisionId
}

export const lockOperation = (tx: Reader, operationId: string): Promise<void> => lock(tx as ContentTransaction, `@openprim/content:operation ${operationId}`)

export async function lockEntry(tx: Reader, id: string): Promise<void> {
  if (!UUID_RE.test(nonEmptyString(id, 'id', 256))) throw unavailable()
  await tx.execute(sql`SELECT id FROM content_entries WHERE id = ${id} FOR UPDATE`)
}

function changeOf(before: ContentEntry | null, after: ContentEntry | null, userId: string | null): ContentChange {
  const { type, id } = (after ?? before)!
  return { action: actionOf(before, after), type, id, userId, at: after?.updatedAt ?? new Date(), before, after }
}

function actionOf(before: ContentEntry | null, after: ContentEntry | null): ContentChange['action'] {
  if (!before) return 'entry.created'
  if (!after) return 'entry.removed'
  if (before.status === after.status) return 'entry.updated'
  if (after.status === 'published') return 'entry.published'
  if (after.status === 'scheduled') return 'entry.scheduled'
  if (after.status === 'trashed') return 'entry.trashed'
  if (before.status === 'trashed') return 'entry.restored'
  return before.status === 'published' || before.status === 'scheduled' ? 'entry.unpublished' : 'entry.updated'
}

function writeDependencies({ sanitize, templates, mayAssign, mayUseMedia }: EntryContentOptions, { isNew = false } = {}): Omit<ContentWriteDependencies, 'outbox' | 'hooks'> {
  const assign = async (userId: string) => {
    if (!mayAssign) throw new ContentLifecycleError('capability-unavailable', 'needs mayAssign', 'author')
    if (!await mayAssign(userId)) throw new ContentLifecycleError('access-denied', 'cannot be this person', 'author')
  }
  return {
    sanitize,
    templates,
    authors: {
      assertAssign: async (actor: Actor, userId) => { if (isNew && userId !== actor.userId) await assign(userId) },
      assertTransfer: (_actor, _from, userId) => assign(userId),
    },
    ...(mayUseMedia ? { capabilities: { validateMediaRef: async (media: ContentMediaRef) => {
      if (!await mayUseMedia(media)) throw new ContentLifecycleError('validation', 'is not available', 'featuredMedia')
    } } } : {}),
  }
}
