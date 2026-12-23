import * as drizzle from 'drizzle-orm'
import type { Querier, TransactionalDatabase } from '@openprim/db'
import { planTerms, readArchiveTerm, writeTerms, type ArchiveMode } from './archive-terms.js'
import { ContentAuthzError, type Actor } from './authz.js'
import {
  UUID_RE,
  type ContentEntry,
  type ContentEntryCompletion,
  type ContentStatus,
  type ContentVisibility,
  type Sanitize,
  type TermRef,
} from './model.js'
import { contentEntries, contentEntryTerms, contentStatusDefinitions, contentTerms, contentTypeDefinitions, type ContentSchema } from './schema.js'
import { isTrue, readCols, toEntry } from './store.js'

// the migrate subpath is self-contained: a consumer types `importContent`'s `opts` from here alone —
// `actor` (authz) and `sanitize` (model) are both re-exported so the seam is callable from types only (agent-legibility).
export type { Actor } from './authz.js'
export type { Sanitize } from './model.js'

export type ContentArchiveEntry = Omit<ContentEntry, keyof ContentEntryCompletion> & Partial<ContentEntryCompletion>

export interface ContentArchive {
  version: 1
  exportedAt: string
  entries: ContentArchiveEntry[]
  /** All categories and tags. With `types`, the ones those entries use, and their parents. Older archives do not have it. */
  terms?: TermRef[]
  settings?: Record<string, unknown>
}

export interface ContentImportReport {
  imported: number
  skipped: number
  /** Why entries were left out. */
  conflicts: string[]
  /** `type/slug` of the entries that had a password. An archive does not hold passwords, so they are private until they get a new one. */
  closed?: string[]
}

export class ContentMigrateError extends Error {
  override readonly name = 'ContentMigrateError'
  constructor(readonly detail: string) {
    super(`content migrate: ${detail}`)
  }
}

// Floors: id must be a real UUID before it lands in the uuid PK; body + entry count are DoS-capped.
// Authz: import is admin-only (canEditAny), fail-closed.
const STATUS_LITERALS: readonly ContentStatus[] = ['draft', 'pending', 'scheduled', 'published', 'trashed']
const VISIBILITY_LITERALS: readonly ContentVisibility[] = ['public', 'private', 'members']
// Entries made with createContentEntry can have letters of any language in their address.
const ARCHIVE_SLUG_RE = /^[\p{L}\p{M}\p{N}]+(?:[-_.~][\p{L}\p{M}\p{N}]+)*$/u
const MAX_SLUG = 200
const MAX_TYPE = 128
const MAX_TITLE = 300
const MAX_BODY_LENGTH = 1_000_000
const MAX_ENTRIES = 100_000
/** Rows per statement. D1 takes at most 100 values in one. */
const CHUNK = 50
const TERM_COLS = {
  id: contentTerms.id,
  taxonomy: contentTerms.taxonomy,
  slug: contentTerms.slug,
  name: contentTerms.name,
  parentId: contentTerms.parentId,
  depth: contentTerms.depth,
}

function assertSanitize(sanitize: unknown): asserts sanitize is Sanitize {
  if (typeof sanitize !== 'function') {
    throw new ContentMigrateError('sanitize required')
  }
}

// Import writes authz-bearing fields (status/author/visibility/publishedAt) from an untrusted archive at
// full fidelity — so the CALLER is gated, not the fields stripped. Fail-closed before any db access.
// Requires BOTH canEditAny (overwrites others' rows) AND canPublish (writes status:'published' — the
// publish-level state store.publish gates behind canPublish; the two are independent booleans, so
// canEditAny alone would let an edit-any-without-publish actor force-publish via restore).
function assertCanImport(actor: Actor | undefined): void {
  if (actor?.canEditAny !== true || actor?.canPublish !== true) {
    throw new ContentAuthzError('update', actor?.id ?? '<anonymous>', 'import requires canEditAny and canPublish')
  }
}

// Export is a FULL unfiltered dump (all statuses + all visibilities) — it bypasses the per-viewer
// visibility floor store.list/getBySlug enforce. So gate the caller: a read-all capability is required.
// canEditAny only (export writes nothing — demanding canPublish would be semantically wrong). Fail-closed.
function assertCanExport(actor: Actor | undefined): void {
  if (actor?.canEditAny !== true) {
    throw new ContentAuthzError('read', actor?.id ?? '<anonymous>', 'export requires canEditAny')
  }
}

function assertTransactional(
  db: Querier<ContentSchema> | TransactionalDatabase<ContentSchema>,
): asserts db is TransactionalDatabase<ContentSchema> {
  if (typeof (db as { transaction?: unknown }).transaction !== 'function') {
    throw new ContentMigrateError('replace mode requires a TransactionalDatabase')
  }
}

function isUniqueViolation(e: unknown): boolean {
  let cur: unknown = e
  while (cur) {
    const code = (cur as { code?: unknown })?.code
    const msg = cur instanceof Error ? cur.message : String(cur)
    if (code === '23505' || /content_entries_type_slug_uq|duplicate key|unique constraint/i.test(msg)) return true
    cur = cur instanceof Error ? (cur as Error & { cause?: unknown }).cause : undefined
  }
  return false
}

type PreparedEntry = {
  ref: string
  id: string | null
  type: string
  slug: string
  updatedAt: Date
  termIds: string[]
  passwordProtected: boolean
  values: Omit<typeof contentEntries.$inferInsert, 'id' | 'updatedAt'> & { updatedAt: Date }
}

/** What this database has now under an id or an address. */
type StoredEntry = { id: string; type: string; slug: string; updatedAt: Date; passwordProtected: boolean }

const place = (entry: { type: string; slug: string }) => JSON.stringify([entry.type, entry.slug])

class ArchiveConflict extends Error {}

/** Dates are text once an archive has been JSON. */
function readDate(value: unknown, field: string): Date | null | undefined {
  if (value === undefined || value === null) return value
  const date = value instanceof Date ? value : typeof value === 'string' ? new Date(value) : null
  if (date === null || Number.isNaN(date.getTime())) throw new ArchiveConflict(`${field} — must be a date`)
  return date
}

function readText(value: unknown, field: string, max: number, required = true): string {
  if (typeof value !== 'string') throw new ArchiveConflict(`${field} — must be text`)
  if (required && value.trim() === '') throw new ArchiveConflict(`${field} — required`)
  if (value.length > max) throw new ArchiveConflict(`${field} — exceeds ${max} chars`)
  return value.trim()
}

function readId(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw new ArchiveConflict(`${field} — must be a valid UUID`)
  return value.toLowerCase()
}

/** A column that an older archive may not have. */
function readOptional<T, F>(value: T | null | undefined, field: string, fallback: F, fits: (value: unknown) => boolean): T | F {
  if (value === undefined || value === null) return fallback
  if (!fits(value)) throw new ArchiveConflict(`${field} — has a value that does not fit`)
  return value
}
const isString = (value: unknown) => typeof value === 'string'
// D1 archives of earlier versions have 0 and 1.
const isBoolean = (value: unknown) => typeof value === 'boolean' || value === 0 || value === 1
const isOpenOrClosed = (value: unknown) => value === 'open' || value === 'closed'
const isInt32 = (value: unknown) => typeof value === 'number' && (value | 0) === value
const isMediaRef = (value: unknown) => typeof value === 'object' && value !== null && isString((value as { id?: unknown }).id)

function prepareEntry(entry: ContentArchiveEntry, ref: string, statuses: ReadonlySet<string>, sanitize: Sanitize, terms: Map<string, TermRef>): PreparedEntry {
  // An absent id is allowed: the entry is new. A present one must be a real UUID before it lands in the uuid PK.
  const id = readId(entry.id, 'id')
  const slug = readText(entry.slug, 'slug', MAX_SLUG)
  if (!ARCHIVE_SLUG_RE.test(slug)) throw new ArchiveConflict('slug — must be letters and digits, joined by one of - _ . ~')
  const type = readText(entry.type, 'type', MAX_TYPE)
  const title = readText(entry.title, 'title', MAX_TITLE, false)
  if (!statuses.has(entry.status)) throw new ArchiveConflict('status — is not a status of this site')
  const visibility = entry.visibility ?? (id === null ? 'public' : 'private') // private = least-exposure fallback
  if (!VISIBILITY_LITERALS.includes(visibility)) throw new ArchiveConflict('visibility — must be public|private|members')
  // DoS floor: an oversize body is refused BEFORE it is sanitized (sanitizing a huge string is the attack).
  if (typeof entry.body !== 'string') throw new ArchiveConflict('body — must be text')
  if (entry.body.length > MAX_BODY_LENGTH) throw new ArchiveConflict(`body — exceeds ${MAX_BODY_LENGTH} chars`)

  const termIds = new Set<string>()
  if (entry.terms != null && !Array.isArray(entry.terms)) throw new ArchiveConflict('terms — must be a list')
  for (const raw of entry.terms ?? []) {
    const term = readArchiveTerm(raw)
    if (term === null) throw new ArchiveConflict('terms — each needs an id, a taxonomy, a slug and a name')
    if (!terms.has(term.id)) terms.set(term.id, term)
    termIds.add(term.id)
  }
  const updatedAt = readDate(entry.updatedAt, 'updatedAt') ?? new Date()
  return {
    ref,
    id,
    type,
    slug,
    updatedAt,
    termIds: [...termIds],
    passwordProtected: entry.passwordProtected === true,
    values: {
      slug,
      type,
      title,
      status: entry.status,
      visibility,
      publishedAt: readDate(entry.publishedAt, 'publishedAt') ?? null,
      author: readText(entry.author, 'author', 256),
      createdAt: readDate(entry.createdAt, 'createdAt') ?? new Date(),
      updatedAt,
      parentId: readId(entry.parentId, 'parentId'),
      menuOrder: readOptional(entry.menuOrder, 'menuOrder', 0, isInt32),
      templateKey: readOptional(entry.templateKey, 'templateKey', null, isString),
      excerpt: readOptional(entry.excerpt, 'excerpt', '', isString),
      featuredMedia: readOptional(entry.featuredMedia, 'featuredMedia', null, isMediaRef),
      commentStatus: readOptional(entry.commentStatus, 'commentStatus', 'open' as const, isOpenOrClosed),
      pingStatus: readOptional(entry.pingStatus, 'pingStatus', 'open' as const, isOpenOrClosed),
      sticky: isTrue(readOptional(entry.sticky, 'sticky', false, isBoolean)),
      format: readOptional(entry.format, 'format', null, isString),
      deletedAt: readDate(entry.deletedAt, 'deletedAt') ?? null,
      lastEditedBy: readText(entry.lastEditedBy || entry.author, 'lastEditedBy', 256),
      typeDefinitionRevision: readOptional(entry.typeDefinitionRevision, 'typeDefinitionRevision', 1, isInt32),
      statusDefinitionRevision: readOptional(entry.statusDefinitionRevision, 'statusDefinitionRevision', 1, isInt32),
      body: sanitize(entry.body),
    },
  }
}

function prepareEntries(
  archive: ContentArchive,
  sanitize: Sanitize,
  statuses: ReadonlySet<string>,
): { prepared: PreparedEntry[]; terms: Map<string, TermRef>; conflicts: string[] } {
  const prepared: PreparedEntry[] = []
  const conflicts: string[] = []
  const terms = new Map<string, TermRef>()
  if (archive.terms !== undefined && !Array.isArray(archive.terms)) throw new ContentMigrateError('archive.terms must be an array')
  for (const raw of archive.terms ?? []) {
    const term = readArchiveTerm(raw)
    if (term === null) throw new ContentMigrateError('archive.terms: each needs an id, a taxonomy, a slug and a name')
    terms.set(term.id, term)
  }

  const seen = new Set<string>()
  for (const entry of archive.entries) {
    const ref = `${entry?.type ?? '?'}/${entry?.slug ?? '?'}`
    try {
      const next = prepareEntry(entry, ref, statuses, sanitize, terms)
      if ((next.id !== null && seen.has(next.id)) || seen.has(place(next))) throw new ArchiveConflict('is in the archive twice')
      if (next.id !== null) seen.add(next.id)
      seen.add(place(next))
      prepared.push(next)
    } catch (error) {
      if (error instanceof ArchiveConflict) conflicts.push(`${ref}: ${error.message}`)
      // generic — never echo a raw driver/parse error (info-disclosure floor, same as §1 aggregateHealth).
      else throw new ContentMigrateError('validation failed')
    }
  }
  return { prepared, terms, conflicts }
}

/** The revision that each type and status has on this site now. Reads leave out an entry that is bound to another one. */
async function currentRevisions(db: Querier<ContentSchema>) {
  const byKey = (rows: readonly { key: string; revision: number }[]) => new Map(rows.map(({ key, revision }) => [key, revision]))
  const types = await db.select({ key: contentTypeDefinitions.key, revision: contentTypeDefinitions.currentRevision }).from(contentTypeDefinitions)
  const statuses = await db.select({ key: contentStatusDefinitions.key, revision: contentStatusDefinitions.currentRevision }).from(contentStatusDefinitions)
  return { types: byKey(types), statuses: byKey(statuses) }
}

/** The five fixed statuses, and the ones this site has defined or already uses. */
async function knownStatuses(db: Querier<ContentSchema>, archive: ContentArchive, defined: Iterable<string>): Promise<ReadonlySet<string>> {
  const known = new Set<string>([...STATUS_LITERALS, ...defined])
  if (archive.entries.every((entry) => known.has(entry?.status))) return known
  for (const { key } of await db.selectDistinct({ key: contentEntries.status }).from(contentEntries)) known.add(key)
  return known
}

export async function exportContent(
  db: Querier<ContentSchema>,
  opts: { actor: Actor; types?: string[]; includeSettings?: boolean },
): Promise<ContentArchive> {
  assertCanExport(opts?.actor) // admin-only full dump, fail-closed BEFORE any db read (typed error even if opts omitted)
  const types = opts?.types?.length ? opts.types : undefined
  const rows = await db
    .select(readCols())
    .from(contentEntries)
    .where(types && drizzle.inArray(contentEntries.type, types))
    .orderBy(contentEntries.id)
  const links = await db.select().from(contentEntryTerms)
  const terms = await db.select(TERM_COLS).from(contentTerms).orderBy(contentTerms.depth, contentTerms.name, contentTerms.id)

  const termAt = new Map(terms.map((term, index) => [term.id, index]))
  const termsOf = new Map<string, number[]>()
  for (const { entryId, termId } of links) {
    const index = termAt.get(termId)
    if (index !== undefined) termsOf.set(entryId, [...(termsOf.get(entryId) ?? []), index])
  }
  const used = new Set<string>()
  const entries: ContentEntry[] = []
  for (const { passwordProtected, ...row } of rows) {
    const own = (termsOf.get(row.id) ?? []).sort((a, b) => a - b).map((index) => terms[index]!)
    for (const term of own) {
      for (let id: string | null = term.id; id !== null && !used.has(id); id = terms[termAt.get(id) ?? -1]?.parentId ?? null) used.add(id)
    }
    entries.push({ ...toEntry(row, own), passwordProtected: isTrue(passwordProtected) })
  }

  const archive: ContentArchive = {
    version: 1,
    exportedAt: new Date().toISOString(),
    entries,
    terms: types ? terms.filter((term) => used.has(term.id)) : terms,
  }

  if (opts?.includeSettings) {
    archive.settings = {}
  }

  return archive
}

type Write = { entry: PreparedEntry; id: string; stored: StoredEntry | undefined }

/** Decides for every entry of the archive what happens to it. Nothing has been written when this returns. */
function planWrites(prepared: readonly PreparedEntry[], storedEntries: readonly StoredEntry[], mode: ArchiveMode) {
  const byId = new Map(storedEntries.map((entry) => [entry.id, entry]))
  const byPlace = new Map(storedEntries.map((entry) => [place(entry), entry]))
  const inArchive = new Set(prepared.map(({ id }) => id))
  const writes: Write[] = []
  const conflicts: string[] = []
  /** From the id in the archive to the id here, also for entries that are newer here. */
  const idFor = new Map<string, string>()
  for (const entry of prepared) {
    const sameId = entry.id === null ? undefined : byId.get(entry.id)
    const samePlace = byPlace.get(place(entry))
    const stored = mode === 'merge' ? sameId ?? samePlace : sameId
    if (mode === 'merge') {
      if (samePlace && samePlace !== sameId && (sameId || inArchive.has(samePlace.id))) {
        conflicts.push(`${entry.ref}: slug — another entry has it here`)
        continue
      }
      if (stored && entry.id !== null) idFor.set(entry.id, stored.id)
      if (stored && entry.updatedAt <= stored.updatedAt) continue
    }
    const id = stored?.id ?? entry.id ?? crypto.randomUUID()
    if (entry.id !== null) idFor.set(entry.id, id)
    writes.push({ entry, id, stored })
  }
  return { writes, conflicts, idFor }
}

function* chunks<T>(items: readonly T[]): Generator<T[]> {
  for (let start = 0; start < items.length; start += CHUNK) yield items.slice(start, start + CHUNK)
}

async function writeLinks(db: Querier<ContentSchema>, entryId: string, termIds: readonly string[], replaces: boolean): Promise<void> {
  if (replaces) await db.delete(contentEntryTerms).where(drizzle.eq(contentEntryTerms.entryId, entryId))
  for (const part of chunks([...new Set(termIds)])) {
    await db.insert(contentEntryTerms).values(part.map((termId) => ({ entryId, termId })))
  }
}

/**
 * Writes one entry and its terms. A merge can run without a transaction, so there the date comes last: when it stops
 * halfway, the next one does not take the entry for a finished one. False when somebody else was faster.
 */
async function writeEntry(
  db: Querier<ContentSchema>,
  { id, values, termIds, stored, mode }: { id: string; values: PreparedEntry['values']; termIds: readonly string[]; stored: StoredEntry | undefined; mode: ArchiveMode },
): Promise<boolean> {
  const merge = mode === 'merge'
  if (stored) {
    const [row] = await db
      .update(contentEntries)
      .set({ ...values, ...(merge ? { updatedAt: stored.updatedAt } : {}) })
      .where(drizzle.and(drizzle.eq(contentEntries.id, id), merge ? drizzle.lt(contentEntries.updatedAt, values.updatedAt) : undefined))
      .returning({ id: contentEntries.id })
    if (!row) return false
  } else {
    try {
      await db.insert(contentEntries).values({ ...values, id, ...(merge ? { updatedAt: new Date(0) } : {}) })
    } catch (error) {
      if (merge && isUniqueViolation(error)) return false
      throw error
    }
  }
  await writeLinks(db, id, termIds, stored !== undefined)
  if (merge) await db.update(contentEntries).set({ updatedAt: values.updatedAt }).where(drizzle.eq(contentEntries.id, id))
  return true
}

/** Entries that stay keep their row, and with it their versions, their password and whatever an app has tied to them. */
async function makeRoom(db: Querier<ContentSchema>, writes: readonly Write[], storedEntries: readonly StoredEntry[]): Promise<void> {
  const kept = new Map(writes.map(({ id, entry }) => [id, place(entry)]))
  for (const part of chunks(storedEntries.filter(({ id }) => !kept.has(id)))) {
    await db.delete(contentEntries).where(drizzle.inArray(contentEntries.id, part.map(({ id }) => id)))
  }
  // Two entries can have swapped addresses since the archive was made.
  for (const { id, ...at } of storedEntries) {
    if (kept.has(id) && kept.get(id) !== place(at)) await db.update(contentEntries).set({ slug: id }).where(drizzle.eq(contentEntries.id, id))
  }
}

async function runImport(
  db: Querier<ContentSchema>,
  archive: ContentArchive,
  { actor, mode, sanitize }: { actor: Actor; mode: ArchiveMode; sanitize: Sanitize },
): Promise<ContentImportReport> {
  const revisions = await currentRevisions(db)
  const { prepared, terms, conflicts } = prepareEntries(archive, sanitize, await knownStatuses(db, archive, revisions.statuses.keys()))
  const rows = await db
    .select({
      id: contentEntries.id,
      type: contentEntries.type,
      slug: contentEntries.slug,
      updatedAt: contentEntries.updatedAt,
      passwordProtected: readCols().passwordProtected,
    })
    .from(contentEntries)
  const storedEntries = rows.map((row) => ({ ...row, passwordProtected: isTrue(row.passwordProtected) }))

  const plan = planWrites(prepared, storedEntries, mode)
  conflicts.push(...plan.conflicts)
  const wanted = mode === 'replace' ? terms : new Map<string, TermRef>()
  if (mode === 'merge') {
    for (const { entry } of plan.writes) {
      for (const termId of entry.termIds) {
        for (let term = terms.get(termId); term && !wanted.has(term.id); term = term.parentId === null ? undefined : terms.get(term.parentId)) wanted.set(term.id, term)
      }
    }
  }
  const termPlan = planTerms(wanted, wanted.size === 0 ? [] : await db.select(TERM_COLS).from(contentTerms), mode)
  const writes = plan.writes.filter(({ entry }) => {
    const problem = entry.termIds.find((id) => termPlan.problems.has(id))
    if (problem === undefined) return true
    const { taxonomy, slug } = terms.get(problem)!
    conflicts.push(`${entry.ref}: ${taxonomy}/${slug} ${termPlan.problems.get(problem)}`)
    return false
  })
  if (mode === 'replace') {
    for (const [id, reason] of termPlan.problems) conflicts.push(`${terms.get(id)?.taxonomy ?? 'term'}/${terms.get(id)?.slug ?? id} ${reason}`)
    // replace deletes → fail-closed on ANY entry or term that cannot be restored (data-loss floor).
    if (conflicts.length > 0) {
      const more = conflicts.length > 5 ? ` and ${conflicts.length - 5} more` : ''
      throw new ContentMigrateError(`replace aborted, nothing was deleted: ${conflicts.slice(0, 5).join('; ')}${more}`)
    }
  }
  if (termPlan.create.length + termPlan.change.length + termPlan.moved.length > 0 && actor.canManageTaxonomy !== true) {
    throw new ContentAuthzError('update', actor.id, 'this archive adds or changes categories or tags, which requires canManageTaxonomy')
  }

  const closed: string[] = []
  let imported = 0
  try {
    if (mode === 'replace') await makeRoom(db, writes, storedEntries)
    await writeTerms(db, termPlan)
    for (const { entry, id, stored } of writes) {
      const { parentId, status = 'draft', typeDefinitionRevision, statusDefinitionRevision } = entry.values
      const values = {
        ...entry.values,
        parentId: parentId == null ? null : plan.idFor.get(parentId) ?? parentId,
        typeDefinitionRevision: revisions.types.get(entry.type) ?? typeDefinitionRevision,
        statusDefinitionRevision: revisions.statuses.get(status) ?? statusDefinitionRevision,
      }
      const lostPassword = entry.passwordProtected && !stored?.passwordProtected
      if (lostPassword) values.visibility = 'private'
      const termIds = entry.termIds.map((termId) => termPlan.idFor.get(termId)!)
      if (await writeEntry(db, { id, values, termIds, stored, mode })) {
        imported++
        if (lostPassword) closed.push(entry.ref)
      } else conflicts.push(`${entry.ref}: somebody saved it here during the import`)
    }
  } catch {
    // generic — never echo a raw driver error (info-disclosure floor).
    throw new ContentMigrateError('write failed')
  }
  return { imported, skipped: archive.entries.length - imported, conflicts, ...(closed.length > 0 ? { closed } : {}) }
}

/**
 * Puts an archive back. `merge` adds what is missing and updates what is older here. `replace` makes the entries and
 * their terms what the archive says and deletes every other entry; terms that the archive does not have stay. When it
 * cannot restore something, `replace` throws before it deletes anything.
 */
export async function importContent(
  db: Querier<ContentSchema> | TransactionalDatabase<ContentSchema>,
  archive: ContentArchive,
  opts: { actor: Actor; mode: 'merge' | 'replace'; sanitize: Sanitize },
): Promise<ContentImportReport> {
  assertCanImport(opts?.actor) // admin-only, fail-closed BEFORE any db access (typed error even if opts omitted)
  assertSanitize(opts.sanitize)

  if (!archive || !Array.isArray(archive.entries)) {
    throw new ContentMigrateError('archive.entries must be an array')
  }
  if (archive.entries.length > MAX_ENTRIES) {
    throw new ContentMigrateError(`archive exceeds ${MAX_ENTRIES} entries`)
  }
  if (opts.mode !== 'replace') return runImport(db, archive, opts)
  assertTransactional(db)
  return db.transaction((tx) => runImport(tx, archive, opts))
}
