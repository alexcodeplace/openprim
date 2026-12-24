import { and, eq, getTableColumns, inArray, sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { ChangedWhileReadingError, readTogether } from '@openprim/db/one-write'
import type { TermRef } from '@openprim/taxonomy'
import { taxonomyAssignments, taxonomyTerms } from '@openprim/taxonomy/schema'
import { assertCan, can, type Actor } from '@openprim/util/actor'
import { authorizeContentAction } from './authz.js'
import type { EntryPartsTransfer } from './entry-parts.js'
import { ENTITY_TYPE, type ContentEntry, type ContentEntryCompletion } from './model.js'
import type { ContentDb } from './query.js'
import type { ContentTypeDefinition } from './registry.js'
import { finishedImport } from './rows.js'
import { contentEntries, type ContentSchema, type ContentSchemaValue } from './schema.js'
import type { ContentStatusDefinition } from './status.js'
import { isForbiddenTransferCredential } from './transfer-credentials.js'

export type ContentArchiveEntry = Omit<ContentEntry, keyof ContentEntryCompletion> & Partial<ContentEntryCompletion>

/** `File` is what `fields` of `exportContent` makes. A file from outside is only checked when `startImport` or `previewImport` reads it. */
export interface ContentArchive<File = unknown> {
  version: 1
  exportedAt: string
  entries: ContentArchiveEntry[]
  /** All categories and tags. With `types`, the ones those entries use, and their parents. Older archives do not have it. */
  terms?: TermRef[]
  /** The content types and statuses of the entries, with all their versions. Older archives do not have them. */
  types?: readonly ContentSchemaValue[]
  statuses?: readonly ContentSchemaValue[]
  /** What the entries were before each change, when it was asked for. */
  revisions?: readonly ContentSchemaValue[]
  settings?: Record<string, unknown>
  /** The fields and blocks of the entries, when they were asked for. `startImport` brings them to another site. */
  fields?: File
}

export type ContentMigrateErrorCode = 'invalid' | 'forbidden' | 'changed' | 'too-large'
const FOR_VISITORS: Record<ContentMigrateErrorCode, { code: string; status: number }> = {
  invalid: { code: 'CONTENT_ARCHIVE_INVALID', status: 422 }, forbidden: { code: 'CONTENT_FORBIDDEN', status: 403 }, changed: { code: 'CONTENT_CHANGED', status: 409 },
  'too-large': { code: 'CONTENT_TOO_BIG', status: 413 },
}
export class ContentMigrateError extends Error {
  get publicError() { return FOR_VISITORS[this.code] }
  override readonly name = 'ContentMigrateError'
  constructor(readonly detail: string, readonly code: ContentMigrateErrorCode = 'invalid') {
    super(`content migrate: ${detail}`)
  }
}

export interface ContentExportOptions<File = unknown> {
  /** Only the entries of these types. Leave it out for all of them. */
  types?: readonly string[]
  /** Also what the entries were before each change. It needs the right to change them, as `listRevisions` does. */
  revisions?: boolean
  /**
   * Also the fields and blocks of the entries. With `revisions`, those of their versions, too. For example
   * `recordFieldsTransfer(options)` of `@openprim/fields/migrate`.
   */
  fields?: EntryPartsTransfer<File>
  /** The type of record that the fields of entries are saved under. `content` when you leave it out. */
  recordType?: string
}

/**
 * One file with all entries, to back up or to move. It needs the right `content.export`, and `readProtected` of every type that has
 * entries with a password. Without it, nothing is exported, because putting such a file back would take their texts away. Passwords are
 * never in it, and autosaves neither.
 */
export async function exportContent<File = unknown>(
  db: ContentDb, actor: Actor, { types, revisions = false, fields, recordType }: ContentExportOptions<File> = {},
): Promise<ContentArchive<File>> {
  assertCan(actor, 'content.export')
  if (types?.length === 0) throw new ContentMigrateError('types is empty. Leave it out to export every type')
  try {
    const archive = await readTogether<ContentSchema, Omit<ContentArchive<File>, 'exportedAt'>>(db, async (reader) => {
      const content = await readArchive(reader as unknown as Querier<ContentSchema>, actor, types, revisions)
      return fields ? { ...content, fields: await readParts(reader, actor, content.entries, revisions, fields, recordType) } : content
    })
    return { ...archive, exportedAt: new Date().toISOString() }
  } catch (error) {
    if (!(error instanceof ChangedWhileReadingError)) throw error
    throw new ContentMigrateError('the content changed all the time, so there is no file. Try again', 'changed')
  }
}

async function readParts<File>(
  db: ContentDb, actor: Actor, entries: readonly { id: string }[], revisions: boolean, parts: EntryPartsTransfer<File>, recordType = 'content',
): Promise<File> {
  if (entries.length > parts.maxRecords) {
    throw new ContentMigrateError(`one file takes the fields of at most ${parts.maxRecords.toLocaleString('en-US')} entries, and these are ${entries.length}. Export fewer types at once with \`types\`, or leave \`fields\` out and take them into files of their own, for example with \`exportFields\` of @openprim/fields/migrate`, 'too-large')
  }
  const { file, complete } = await parts.export(db, actor, { records: entries.map(({ id }) => ({ type: recordType, id })), revisions })
  if (!complete) throw new ContentMigrateError('needs the right to read the fields of all these entries', 'forbidden')
  return file
}

export const TERM_COLS = {
  id: taxonomyTerms.id,
  taxonomy: taxonomyTerms.taxonomy,
  slug: taxonomyTerms.slug,
  name: taxonomyTerms.name,
  parentId: taxonomyTerms.parentId,
  depth: taxonomyTerms.depth,
}

export const readCols = () => ({
  ...getTableColumns(contentEntries),
  passwordProtected: sql<unknown>`EXISTS (SELECT 1 FROM content_password_credentials pc WHERE pc.entry_id = content_entries.id)`,
})

/** Drivers give a condition back as a boolean, a number or text. */
export const isTrue = (value: unknown): boolean => value === true || value === 1 || value === '1' || value === 't'

type Row = typeof contentEntries.$inferSelect

async function readArchive(db: Querier<ContentSchema>, actor: Actor, types: readonly string[] | undefined, withRevisions: boolean): Promise<Omit<ContentArchive, 'exportedAt' | 'fields'>> {
  const rows = await db
    .select(readCols())
    .from(contentEntries)
    .where(and(types && inArray(contentEntries.type, [...types]), finishedImport('content_entries')))
    .orderBy(contentEntries.id)
  const allTypes = await readDefinitions(db, 'type'), allStatuses = await readDefinitions(db, 'status')
  const chosen = [...allTypes.values()].filter(({ key }) => !types || types.includes(key))
  const unknown = types?.filter((key) => !allTypes.has(key) && !rows.some(({ type }) => type === key)) ?? []
  if (unknown.length > 0) throw new ContentMigrateError(`there is no content type ${unknown.join(', ')}`)
  assertMayTake(actor, rows, chosen, allTypes, allStatuses, withRevisions)

  const links = await db.select({ entryId: taxonomyAssignments.entityId, termId: taxonomyAssignments.termId }).from(taxonomyAssignments).where(eq(taxonomyAssignments.entityType, ENTITY_TYPE))
  const terms = await db.select(TERM_COLS).from(taxonomyTerms).where(sql`NOT ${taxonomyTerms.pending}`).orderBy(taxonomyTerms.depth, taxonomyTerms.name, taxonomyTerms.id)
  const termAt = new Map(terms.map((term, index) => [term.id, index]))
  const termsOf = new Map<string, number[]>()
  for (const { entryId, termId } of links) {
    const index = termAt.get(termId)
    if (index !== undefined) termsOf.set(entryId, [...(termsOf.get(entryId) ?? []), index])
  }
  const used = new Set<string>()
  const use = (termId: string) => {
    for (let id: string | null = termId; id !== null && termAt.has(id) && !used.has(id); id = terms[termAt.get(id)!]!.parentId) used.add(id)
  }
  const entries = rows.map(({ passwordProtected, ...row }): ContentEntry => {
    const own = (termsOf.get(row.id) ?? []).sort((a, b) => a - b).map((index) => terms[index]!)
    for (const { id } of own) use(id)
    return toEntry(row, own, isTrue(passwordProtected))
  })

  const revisions = withRevisions ? await readRevisions(db, types, new Set(rows.map(({ id }) => id))) : undefined
  const kept = (revisions ?? []) as unknown as { termIds: string[]; snapshot?: { status?: string } }[]
  for (const { termIds } of kept) termIds.forEach(use)

  const definitions = chosen.flatMap(({ definition, versions }) => [definition, ...versions.map((version) => version.definition)])
  const statusKeys = new Set([...rows.map(({ status }) => status), ...kept.flatMap(({ snapshot }) => snapshot?.status ?? []), ...definitions.flatMap(({ statusKeys: keys }) => keys ?? [])])
  // Products and other records can have terms in the same table.
  const taxonomies = new Set(definitions.flatMap((definition) => definition.taxonomies))
  return {
    version: 1,
    entries,
    terms: terms.filter((term) => used.has(term.id) || (!types && taxonomies.has(term.taxonomy))),
    types: chosen.map((type) => fileValue(type, 'types')),
    statuses: [...allStatuses.values()].filter(({ key }) => statusKeys.has(key)).map((status) => fileValue(status, 'statuses')),
    ...(revisions ? { revisions } : {}),
  }
}

function toEntry(row: Row, terms: TermRef[], passwordProtected: boolean): ContentEntry {
  const { hostSessionId: _hostSessionId, ...columns } = row
  return { ...columns, terms, sticky: isTrue(row.sticky), passwordProtected }
}

interface StoredDefinition<Definition> {
  key: string
  origin: string
  version: number
  revision: number
  active: boolean
  canonicalHash: string
  definition: Definition
  versions: { revision: number; canonicalHash: string; definition: Definition; origin: string; createdAt: string }[]
}
type StoredType = StoredDefinition<ContentTypeDefinition>
type StoredStatus = StoredDefinition<ContentStatusDefinition>

async function readDefinitions(db: Querier<ContentSchema>, kind: 'type'): Promise<ReadonlyMap<string, StoredType>>
async function readDefinitions(db: Querier<ContentSchema>, kind: 'status'): Promise<ReadonlyMap<string, StoredStatus>>
async function readDefinitions(db: Querier<ContentSchema>, kind: 'type' | 'status'): Promise<ReadonlyMap<string, StoredDefinition<unknown>>> {
  const table = `content_${kind}_definitions` as const
  const rows = await db.execute<{ key: string; origin: string; version: number; active: unknown; revision: number; canonicalHash: string; definition: unknown }>(sql`
    SELECT key, origin, version, active, current_revision AS revision, canonical_hash AS "canonicalHash", definition
    FROM ${sql.identifier(table)} WHERE ${finishedImport(table)} ORDER BY key`)
  const versions = await db.execute<{ key: string; revision: number; canonicalHash: string; definition: unknown; origin: string; createdAt: unknown }>(sql`
    SELECT definition_key AS key, revision, canonical_hash AS "canonicalHash", definition, origin, created_at AS "createdAt"
    FROM content_definition_versions WHERE definition_kind = ${kind} AND ${finishedImport('content_definition_versions')} ORDER BY definition_key, revision`)
  return new Map(rows.map((row) => [row.key, {
    key: row.key, origin: row.origin, version: Number(row.version), revision: Number(row.revision), active: isTrue(row.active), canonicalHash: row.canonicalHash,
    definition: fromJson(row.definition),
    versions: versions.filter(({ key }) => key === row.key).map((version) => ({
      revision: Number(version.revision), canonicalHash: version.canonicalHash, definition: fromJson(version.definition), origin: version.origin, createdAt: dateText(version.createdAt),
    })),
  }]))
}

async function readRevisions(db: Querier<ContentSchema>, types: readonly string[] | undefined, entries: ReadonlySet<string>): Promise<ContentSchemaValue[]> {
  const ofTypes = types ? sql`AND entry_id IN (SELECT id FROM content_entries WHERE type IN (${sql.join(types.map((type) => sql`${type}`), sql`, `)}))` : sql.empty()
  const rows = await db.execute<Record<'id' | 'entryId' | 'title' | 'body' | 'slug' | 'type' | 'editor', string> & Record<'seq' | 'termIds' | 'snapshot' | 'createdAt', unknown>>(sql`
    SELECT id, entry_id AS "entryId", seq, title, body, slug, type, term_ids AS "termIds", snapshot, editor, created_at AS "createdAt"
    FROM content_revisions WHERE ${finishedImport('content_revisions')} ${ofTypes} ORDER BY entry_id, seq, id`)
  return rows.filter(({ entryId }) => entries.has(entryId)).map(({ seq, termIds, snapshot, createdAt, ...row }) => fileValue({
    ...row, seq: Number(seq), termIds: fromJson(termIds),
    // A long text is kept only once, next to the snapshot.
    ...(snapshot === null ? {} : { snapshot: { body: row.body, ...fromJson(snapshot) as object } }), createdAt: dateText(createdAt),
  }, 'revisions'))
}

/** Asks for all rights before anything is given out, and names the types that need more. */
function assertMayTake(
  actor: Actor, rows: readonly (Row & { passwordProtected: unknown })[], chosen: readonly StoredType[],
  types: ReadonlyMap<string, StoredType>, statuses: ReadonlyMap<string, StoredStatus>, withRevisions: boolean,
): void {
  const refuse = (keys: Iterable<string>, needs: string) => {
    const names = [...new Set(keys)].sort()
    if (names.length > 0) throw new ContentMigrateError(`needs ${needs} of ${names.join(', ')}`, 'forbidden')
  }
  // A type that is not registered here, or that names no rights, has the ones that it would get.
  const has = (key: string, right: 'readProtected' | 'manageType' | 'editOthers') => can(actor, rightsOf(types.get(key))?.[right] ?? `${key}.${right}`)
  refuse(chosen.filter(({ key, definition }) => definition.canExport === false && !has(key, 'manageType')).map(({ key }) => key), 'the right manageType, because canExport is off,')
  refuse(rows.filter((row) => isTrue(row.passwordProtected) && !has(row.type, 'readProtected')).map(({ type }) => type), 'the right readProtected, because entries have a password,')
  if (withRevisions) refuse(rows.filter((row) => !mayEdit(actor, row, types.get(row.type), statuses.get(row.status), has)).map(({ type }) => type), 'the right to change the entries, because their versions are asked for,')
}

function mayEdit(
  actor: Actor, { id, author, status: statusKey, visibility, type: typeKey }: Row, type: StoredType | undefined, status: StoredStatus | undefined,
  has: (key: string, right: 'editOthers') => boolean,
): boolean {
  if (!type || !rightsOf(type) || !status) return has(typeKey, 'editOthers')
  try {
    authorizeContentAction({ actor, type: resolved(type), status: resolved(status), operation: 'edit', entry: { id, author, status: statusKey, visibility } })
    return true
  } catch {
    return false
  }
}

const rightsOf = (type: StoredType | undefined): Partial<ContentTypeDefinition['capabilities']> | undefined => type?.definition.capabilities

const resolved = <Definition extends object>({ definition, active, origin, version, revision, canonicalHash }: StoredDefinition<Definition>) =>
  ({ ...definition, active, origin: origin === 'code' ? 'code' as const : 'db' as const, version, revision, canonicalHash })

const fromJson = (value: unknown) => typeof value === 'string' ? JSON.parse(value) as never : value as never
const dateText = (value: unknown): string => (value instanceof Date ? value : new Date(String(value))).toISOString()

/** A value as it is in a file, and never something that looks like a password. */
function fileValue(value: unknown, field: string): ContentSchemaValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') return value
  if (Array.isArray(value)) return value.map((item, index) => fileValue(item, `${field}.${index}`))
  return Object.fromEntries(Object.entries(value as object).filter(([, child]) => child !== undefined).map(([key, child]) => {
    if (isForbiddenTransferCredential(key, child)) throw new ContentMigrateError(`${field}.${key} — looks like a password`)
    return [key, fileValue(child, `${field}.${key}`)]
  }))
}
