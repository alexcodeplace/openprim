import {
  and,
  asc,
  desc,
  eq,
  gte,
  isNull,
  lte,
  or,
  sql,
  type SQL,
  type SQLWrapper,
} from 'drizzle-orm'
import type { Dialect, Querier } from '@openprim/db'
import { isD1Client } from '@openprim/db/locking'
import type { PortableQuerier } from '@openprim/db/sqlite/d1'
import { isPublishedStatus } from './authz.js'
import { can, type Actor } from '@openprim/util/actor'
import { UUID_RE, type ContentEntry, type ContentMediaRef, type ContentVisibility, type TermRef } from './model.js'
import type { ResolvedContentType } from './registry.js'
import { finishedImport, readRows } from './rows.js'
import { contentEntries, type ContentSchema } from './schema.js'
import type { ResolvedContentStatus } from './status.js'

/** A PostgreSQL client or transaction, or a D1 client. */
export type ContentDb = PortableQuerier<ContentSchema>

const MAX_ARRAY_FILTER = 500
const MAX_TAXONOMY_FILTERS = 32
const MAX_SEARCH_LENGTH = 2_000

export type ContentListOrder = 'title' | 'author' | 'createdAt' | 'updatedAt' | 'publishedAt' | 'menuOrder'
export interface ContentListQuery {
  types?: string[]
  statuses?: string[]
  authors?: string[]
  parentId?: string | null
  search?: string
  taxonomy?: Array<{ taxonomy: string; termIds: string[]; operator?: 'and' | 'or' }>
  date?: { after?: Date; before?: Date; field?: 'createdAt' | 'updatedAt' | 'publishedAt' }
  visibility?: ContentVisibility[]
  slugs?: string[]
  includeIds?: string[]
  excludeIds?: string[]
  orderBy?: ContentListOrder
  direction?: 'asc' | 'desc'
}
export interface ContentQueryContext {
  actor: Actor
  types: readonly ResolvedContentType[]
  statuses: readonly ResolvedContentStatus[]
}
export type ContentQueryErrorCode = 'validation' | 'integrity'
export class ContentQueryError extends Error {
  get publicError() { return this.code === 'validation' ? { code: 'CONTENT_QUERY_INVALID', status: 422 } : null }
  override readonly name = 'ContentQueryError'
  constructor(readonly code: ContentQueryErrorCode, readonly detail: string, readonly field?: string) {
    super(`content query ${code}: ${detail}${field ? ` (${field})` : ''}`)
  }
}

function fail(detail: string, field?: string): never {
  throw new ContentQueryError('validation', detail, field)
}
function normalizedStrings(value: unknown, field: string, max = MAX_ARRAY_FILTER): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > max) fail(`must be an array with at most ${max} items`, field)
  const seen = new Set<string>()
  const output: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || item.trim().length === 0 || item.length > 256) fail('contains an invalid string', field)
    const normalized = item.trim()
    if (!seen.has(normalized)) { seen.add(normalized); output.push(normalized) }
  }
  return output
}
function normalizedUuidStrings(value: unknown, field: string): string[] | undefined {
  const values = normalizedStrings(value, field)
  if (values?.some((item) => !UUID_RE.test(item))) fail('contains an invalid UUID', field)
  return values
}
function validDate(value: unknown, field: string): Date | undefined {
  if (value === undefined) return undefined
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) fail('must be a valid Date', field)
  return new Date(value.getTime())
}
function normalizedQuery(query: ContentListQuery): Required<Pick<ContentListQuery, 'orderBy' | 'direction'>> & ContentListQuery {
  if (typeof query !== 'object' || query === null || Array.isArray(query)) fail('must be an object', 'query')
  const allowed=new Set(['types','statuses','authors','parentId','search','taxonomy','date','visibility','slugs','includeIds','excludeIds','orderBy','direction'])
  for(const key of Object.keys(query))if(!allowed.has(key))fail('contains an unsupported property',`query.${key}`)
  const orderBy = query.orderBy ?? 'updatedAt'
  if (!['title','author','createdAt','updatedAt','publishedAt','menuOrder'].includes(orderBy)) fail('has an unsupported value', 'orderBy')
  const direction = query.direction ?? 'desc'
  if (direction !== 'asc' && direction !== 'desc') fail('must be asc or desc', 'direction')
  if (query.search !== undefined && typeof query.search !== 'string') fail('must be a string', 'search')
  const search = query.search?.trim()
  if (search !== undefined && (search.length === 0 || search.length > MAX_SEARCH_LENGTH)) fail(`must contain 1..${MAX_SEARCH_LENGTH} characters`, 'search')
  const visibility = normalizedStrings(query.visibility, 'visibility') as ContentVisibility[] | undefined
  if (visibility?.some((item) => !['public','private','members'].includes(item))) fail('contains an invalid visibility', 'visibility')
  const parentId = query.parentId
  if (parentId !== undefined && parentId !== null && (typeof parentId !== 'string' || !UUID_RE.test(parentId))) {
    fail('must be null or a UUID', 'parentId')
  }
  if (query.date !== undefined && (typeof query.date !== 'object' || query.date === null || Array.isArray(query.date))) {
    fail('must be an object', 'date')
  }
  const date = query.date === undefined ? undefined : {
    after: validDate(query.date.after, 'date.after'),
    before: validDate(query.date.before, 'date.before'),
    field: query.date.field ?? 'publishedAt',
  }
  if (date && !['createdAt','updatedAt','publishedAt'].includes(date.field)) fail('has an unsupported value', 'date.field')
  if (date?.after && date.before && date.after.getTime() > date.before.getTime()) fail('after must not be later than before', 'date')
  if (query.taxonomy !== undefined && (!Array.isArray(query.taxonomy) || query.taxonomy.length > MAX_TAXONOMY_FILTERS)) fail(`must contain at most ${MAX_TAXONOMY_FILTERS} filters`, 'taxonomy')
  const taxonomy = query.taxonomy?.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail('must be an object', `taxonomy.${index}`)
    if (typeof item.taxonomy !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(item.taxonomy)) fail('has an invalid taxonomy key', `taxonomy.${index}.taxonomy`)
    const termIds = normalizedUuidStrings(item.termIds, `taxonomy.${index}.termIds`) ?? []
    if (termIds.length === 0) fail('must contain at least one term id', `taxonomy.${index}.termIds`)
    const operator = item.operator ?? 'or'
    if (operator !== 'and' && operator !== 'or') fail('must be and or or', `taxonomy.${index}.operator`)
    return { taxonomy: item.taxonomy, termIds, operator }
  })
  return {
    ...query,
    orderBy,
    direction,
    ...(search === undefined ? {} : { search }),
    types: normalizedStrings(query.types, 'types'),
    statuses: normalizedStrings(query.statuses, 'statuses'),
    authors: normalizedStrings(query.authors, 'authors'),
    visibility,
    slugs: normalizedStrings(query.slugs, 'slugs'),
    includeIds: normalizedUuidStrings(query.includeIds, 'includeIds'),
    excludeIds: normalizedUuidStrings(query.excludeIds, 'excludeIds'),
    ...(date === undefined ? {} : { date }),
    ...(taxonomy === undefined ? {} : { taxonomy }),
  }
}

function statusMap(context: ContentQueryContext): Map<string, ResolvedContentStatus> {
  const map = new Map<string, ResolvedContentStatus>()
  for (const status of context.statuses) {
    if (map.has(status.key)) throw new ContentQueryError('integrity', `duplicate resolved status ${status.key}`)
    map.set(status.key, status)
  }
  return map
}
function typeMap(context: ContentQueryContext): Map<string, ResolvedContentType> {
  const map = new Map<string, ResolvedContentType>()
  for (const type of context.types) {
    if (map.has(type.key)) throw new ContentQueryError('integrity', `duplicate resolved type ${type.key}`)
    map.set(type.key, type)
  }
  return map
}
function assertKnownFilters(query: ContentListQuery, context: ContentQueryContext): void {
  const types = typeMap(context)
  const statuses = statusMap(context)
  for (const key of query.types ?? []) if (!types.has(key)) fail(`unknown content type ${key}`, 'types')
  for (const key of query.statuses ?? []) if (!statuses.has(key)) fail(`unknown content status ${key}`, 'statuses')
}

/** Entries of an import that is not published yet are for nobody. Of the others, everybody sees what visitors see, and rights add to that. */
function readablePredicate(context: ContentQueryContext, dialect: Dialect): SQL {
  const types = context.types.filter((type) => type.active && type.publiclyQueryable)
  const statuses = context.statuses.filter((status) => isPublishedStatus(status) && status.publiclyQueryable)
  const open = types.length === 0 || statuses.length === 0 ? sql`FALSE` : and(
    eq(contentEntries.visibility, 'public'),
    isNull(contentEntries.deletedAt),
    atRevision(contentEntries.type, contentEntries.typeDefinitionRevision, types, dialect),
    atRevision(contentEntries.status, contentEntries.statusDefinitionRevision, statuses, dialect),
  )
  return and(finishedImport('content_entries'), or(open, authorizedTypeStatusPredicate(context, dialect)))!
}

function atRevision(key: SQLWrapper, revision: SQLWrapper, definitions: readonly { key: string; revision: number }[], dialect: Dialect): SQL {
  return dialect === 'sqlite'
    ? sql`(${key}, ${revision}) IN (SELECT key, value FROM json_each(${JSON.stringify(Object.fromEntries(definitions.map((item) => [item.key, item.revision])))}))`
    : or(...definitions.map((item) => and(eq(key as typeof contentEntries.type, item.key), eq(revision as typeof contentEntries.typeDefinitionRevision, item.revision))))!
}

/** D1 takes at most 100 values in a statement, so there a list goes as one. */
function oneOf(column: SQLWrapper, values: readonly string[], dialect: Dialect): SQL {
  return dialect === 'sqlite' ? sql`${column} IN (SELECT value FROM json_each(${JSON.stringify(values)}))` : sql`${column} IN (${sql.join(values.map((value) => sql`${value}`), sql`, `)})`
}

function authorizedTypeStatusPredicate(context: ContentQueryContext, dialect: Dialect): SQL {
  if (typeof context.actor?.userId !== 'string') fail('actor is required', 'actor')
  const { actor } = context
  const statuses = statusMap(context)
  const readable = context.types.filter(type => can(actor, type.capabilities.read))
  if (readable.length === 0 || statuses.size === 0) return sql`FALSE`
  const scopes = readable.map(type => {
    const visibility: ContentVisibility[] = ['public']
    // As in authorizeContentAction: whoever may edit an entry also reads it before it is published, and when it is for members.
    const edits = can(actor, type.capabilities.editOthers) ? 'all'
      : can(actor, type.capabilities.editOwn) ? 'own' : 'none'
    if (can(actor, 'content.members') || edits === 'all') visibility.push('members')
    if (can(actor, type.capabilities.readPrivate)) visibility.push('private')
    return { type, visibility, edits }
  })
  const live = isNull(contentEntries.deletedAt)

  if (dialect === 'sqlite') {
    // Bind registry data independently of its size. A type's omitted status list uses
    // the shared registry, so unrestricted types never duplicate all resolved statuses.
    const types = Object.fromEntries(scopes.map(({ type, visibility, edits }) => [type.key, {
      revision: type.revision, visibility, edits, statuses: type.statusKeys ?? null,
    }]))
    const published = [...statuses.values()].filter(isPublishedStatus).map(status => status.key)
    const revisions = Object.fromEntries([...statuses.values()].map(status => [status.key, status.revision]))
    return sql`${live}
      AND (${contentEntries.status}, ${contentEntries.statusDefinitionRevision}) IN (
        SELECT key, value FROM json_each(${JSON.stringify(revisions)})
      )
      AND EXISTS (
        SELECT 1 FROM json_each(${JSON.stringify(types)}) AS authorized_type
        WHERE authorized_type.key = ${contentEntries.type}
          AND json_extract(authorized_type.value, '$.revision') = ${contentEntries.typeDefinitionRevision}
          AND (
            json_type(authorized_type.value, '$.statuses') = 'null'
            OR ${contentEntries.status} IN (
              SELECT value FROM json_each(authorized_type.value, '$.statuses')
            )
          )
          AND (
            (
              ${contentEntries.visibility} IN (SELECT value FROM json_each(authorized_type.value, '$.visibility'))
              AND (
                json_extract(authorized_type.value, '$.edits') = 'all'
                OR ${contentEntries.status} IN (SELECT value FROM json_each(${JSON.stringify(published)}))
              )
            )
            OR (
              json_extract(authorized_type.value, '$.edits') = 'own'
              AND ${contentEntries.author} = ${actor.userId}
              AND (
                ${contentEntries.visibility} = 'members'
                OR ${contentEntries.visibility} IN (SELECT value FROM json_each(authorized_type.value, '$.visibility'))
              )
            )
          )
      )`
  }

  const branches: SQL[] = []
  const allStatusKeys = [...statuses.keys()]
  const own = eq(contentEntries.author, actor.userId)
  for (const { type, visibility, edits } of scopes) {
    const statusBranches: SQL[] = []
    for (const key of type.statusKeys ?? allStatusKeys) {
      const status = statuses.get(key)
      if (!status) continue
      if (edits === 'none' && !isPublishedStatus(status)) continue
      const onlyOwn = edits === 'own' && !isPublishedStatus(status) ? own : undefined
      statusBranches.push(and(eq(contentEntries.status, key), eq(contentEntries.statusDefinitionRevision, status.revision), onlyOwn)!)
    }
    if (statusBranches.length === 0) continue
    branches.push(and(
      eq(contentEntries.type, type.key),
      eq(contentEntries.typeDefinitionRevision, type.revision),
      or(...statusBranches)!,
      or(...visibility.map(value => eq(contentEntries.visibility, value)), edits === 'own' ? and(eq(contentEntries.visibility, 'members'), own) : undefined)!,
    )!)
  }
  return branches.length === 0 ? sql`FALSE` : and(live, or(...branches))!
}

export function buildContentQueryPredicate(
  queryInput: ContentListQuery,
  context: ContentQueryContext,
  dialect: Dialect = 'postgres',
): SQL {
  const query = normalizedQuery(queryInput)
  assertKnownFilters(query, context)
  const conditions: SQL[] = [readablePredicate(context, dialect)]
  if (query.types?.length) conditions.push(oneOf(contentEntries.type, query.types, dialect))
  if (query.slugs?.length) conditions.push(oneOf(contentEntries.slug, query.slugs, dialect))
  if (query.statuses?.length) conditions.push(oneOf(contentEntries.status, query.statuses, dialect))
  if (query.authors?.length) conditions.push(oneOf(contentEntries.author, query.authors, dialect))
  if (query.parentId !== undefined) conditions.push(query.parentId === null ? isNull(contentEntries.parentId) : eq(contentEntries.parentId, query.parentId))
  if (query.visibility?.length) conditions.push(oneOf(contentEntries.visibility, query.visibility, dialect))
  if (query.includeIds?.length) conditions.push(oneOf(contentEntries.id, query.includeIds, dialect))
  if (query.excludeIds?.length) conditions.push(sql`NOT ${oneOf(contentEntries.id, query.excludeIds, dialect)}`)
  if (query.date) {
    const column = query.date.field === 'createdAt' ? contentEntries.createdAt : query.date.field === 'updatedAt' ? contentEntries.updatedAt : contentEntries.publishedAt
    if (query.date.after) {
      conditions.push(dialect === 'sqlite'
        ? sql`julianday(${column}) >= julianday(${query.date.after.toISOString()})`
        : gte(column, query.date.after))
    }
    if (query.date.before) {
      conditions.push(dialect === 'sqlite'
        ? sql`julianday(${column}) <= julianday(${query.date.before.toISOString()})`
        : lte(column, query.date.before))
    }
  }
  for (const filter of query.taxonomy ?? []) {
    if (filter.operator === 'or') {
      conditions.push(sql`EXISTS (SELECT 1 FROM content_entry_terms cet JOIN content_terms ct ON ct.id = cet.term_id
        WHERE cet.entry_id = ${contentEntries.id} AND ct.taxonomy = ${filter.taxonomy}
          AND ${oneOf(sql`ct.id`, filter.termIds, dialect)})`)
    } else {
      for (const termId of filter.termIds) {
        conditions.push(sql`EXISTS (SELECT 1 FROM content_entry_terms cet JOIN content_terms ct ON ct.id = cet.term_id
          WHERE cet.entry_id = ${contentEntries.id} AND ct.taxonomy = ${filter.taxonomy} AND ct.id = ${termId})`)
      }
    }
  }
  // Otherwise a search would tell which words a protected body contains.
  if (query.search !== undefined) {
    const open = context.types.filter((type) => mayReadProtected(context.actor, type)).map((type) => type.key)
    const unprotected = sql`NOT EXISTS (SELECT 1 FROM content_password_credentials pc WHERE pc.entry_id = content_entries.id)`
    if (open.length < context.types.length) conditions.push(open.length ? or(unprotected, oneOf(contentEntries.type, open, dialect))! : unprotected)
  }
  return and(...conditions)!
}

const MAX_WORDS = 10

/** lower() of D1, and of some PostgreSQL databases, knows only A to Z. There a word of another script is found as it is usually written. */
function spellings(word: string): string[] {
  const [first = '', ...rest] = word
  return [...new Set([word, first.toUpperCase() + rest.join(''), word.toUpperCase()].map((form) => form.replace(/[A-Z]/g, (letter) => letter.toLowerCase())))]
}

/** Every word has to be in the title, the address, the excerpt or the text. */
function wordsPredicate(search: string, dialect: Dialect): SQL {
  const position = sql.raw(dialect === 'sqlite' ? 'instr' : 'strpos')
  const text = sql`lower(${contentEntries.title} || ' ' || ${contentEntries.slug} || ' ' || ${contentEntries.excerpt} || ' ' || ${contentEntries.body})`
  const words = [...new Set(search.toLowerCase().split(/\s+/).filter(Boolean))].slice(0, MAX_WORDS)
  return and(...words.map((word) => or(...spellings(word).map((form) => sql`${position}(${text}, ${form}) > 0`))))!
}

export interface ReadEntriesOptions {
  readonly withTotal?: boolean
  readonly withStatusCounts?: boolean
}
export interface EntriesPage {
  readonly items: readonly ContentEntry[]
  readonly hasMore: boolean
  readonly total?: number
  readonly statusCounts?: Readonly<Record<string, number>>
}

/** The same reads on both databases. D1 runs them together. */
export async function readEntries(
  db: ContentDb,
  queryInput: ContentListQuery,
  { offset, limit }: { offset: number; limit: number },
  context: ContentQueryContext,
  { withTotal = false, withStatusCounts = false }: ReadEntriesOptions = {},
): Promise<EntriesPage> {
  const d1 = isD1Client(db), dialect = d1 ? 'sqlite' : 'postgres'
  const query = normalizedQuery(queryInput)
  const where = (part: ContentListQuery) => {
    const predicate = buildContentQueryPredicate(part, context, dialect)
    return query.search === undefined ? predicate : and(predicate, wordsPredicate(query.search, dialect))!
  }
  const [firstOrder, secondOrder] = orderExpression(query, dialect)
  const page = sql`FROM content_entries WHERE ${where(query)} ORDER BY ${firstOrder}, ${secondOrder} LIMIT ${limit + 1} OFFSET ${offset}`
  const statements = [
    sql`SELECT ${ENTRY_SELECT} ${page}`,
    termsQuery(sql`SELECT id ${page}`),
    ...(withTotal ? [sql`SELECT COUNT(*) AS total FROM content_entries WHERE ${where(query)}`] : []),
    ...(withStatusCounts ? [sql`SELECT status, COUNT(*) AS total FROM content_entries WHERE ${where({ ...query, statuses: undefined })} GROUP BY status`] : []),
  ] as const
  const results: unknown[] = []
  if (d1) {
    const [first, ...rest] = statements.map((statement) => db.prepare(statement))
    results.push(...await db.batch([first!, ...rest]))
  } else {
    for (const statement of statements) results.push(await readRows(db as Querier<ContentSchema>, statement))
  }
  const [rows, terms, ...more] = results as [QueryRow[], QueryTermRow[], ...(CountRow | StatusCountRow)[][]]
  const total = withTotal ? readCount(more.shift()?.[0]?.total) : undefined
  const counts = new Map(((more.shift() ?? []) as StatusCountRow[]).map((row) => [row.status, readCount(row.total)]))
  return {
    items: projectRows(rows.slice(0, limit), terms, context),
    hasMore: rows.length > limit,
    ...(total === undefined ? {} : { total }),
    ...(withStatusCounts ? { statusCounts: Object.fromEntries(context.statuses.map(({ key }) => [key, counts.get(key) ?? 0])) } : {}),
  }
}

function mayReadProtected(actor: Actor, type: ResolvedContentType): boolean {
  return can(actor, type.capabilities.readProtected)
}

interface QueryRow extends Record<string, unknown> {
  id: string; slug: string; type: string; title: string; body: string; status: string; visibility: ContentVisibility
  publishedAt: Date | string | null; author: string; createdAt: Date | string; updatedAt: Date | string
  parentId: string | null; menuOrder: number | string; templateKey: string | null; excerpt: string; featuredMedia: unknown
  commentStatus: 'open'|'closed'; pingStatus: 'open'|'closed'; sticky: boolean|number|string; format: string|null
  deletedAt: Date|string|null; lastEditedBy: string; typeDefinitionRevision: number|string; statusDefinitionRevision: number|string
  passwordProtected: boolean|number|string
}
function bool(value: unknown): boolean { return value === true || value === 1 || value === '1' || value === 'true' }
function date(value: Date|string, field: string): Date {
  const parsed = value instanceof Date ? new Date(value.getTime()) : new Date(value)
  if (Number.isNaN(parsed.getTime())) throw new ContentQueryError('integrity', `stored ${field} timestamp is invalid`)
  return parsed
}
function json(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) as unknown } catch { return value }
}
const ENTRY_SELECT = sql.raw(`id, slug, type, title, body, status, visibility,
  published_at AS "publishedAt", author, created_at AS "createdAt", updated_at AS "updatedAt",
  parent_id AS "parentId", menu_order AS "menuOrder", template_key AS "templateKey", excerpt,
  featured_media AS "featuredMedia", comment_status AS "commentStatus", ping_status AS "pingStatus",
  sticky, format, deleted_at AS "deletedAt", last_edited_by AS "lastEditedBy",
  type_definition_revision AS "typeDefinitionRevision", status_definition_revision AS "statusDefinitionRevision",
  EXISTS (SELECT 1 FROM content_password_credentials c WHERE c.entry_id = content_entries.id) AS "passwordProtected"`)

type QueryTermRow = {
  entryId: string; id: string; taxonomy: string; slug: string; name: string; parentId: string | null; depth: number | string
}

function termsQuery(matchingIds: SQL): SQL {
  return sql`SELECT et.entry_id AS "entryId", t.id, t.taxonomy, t.slug, t.name, t.parent_id AS "parentId", t.depth
    FROM content_entry_terms et JOIN content_terms t ON t.id = et.term_id
    WHERE et.entry_id IN (${matchingIds})
    ORDER BY et.entry_id, t.depth, t.name, t.id`
}

function termsByEntries(ids: readonly string[], rows: readonly QueryTermRow[]): Map<string, TermRef[]> {
  const map = new Map<string, TermRef[]>()
  for (const id of ids) map.set(id, [])
  for (const row of rows) map.get(row.entryId)?.push(Object.freeze({id:row.id,taxonomy:row.taxonomy,slug:row.slug,name:row.name,parentId:row.parentId,depth:Number(row.depth)}))
  return map
}

/** The body of a password-protected entry is left empty for a actor without the type's `readProtected` capability. */
function projectRows(rows: readonly QueryRow[], termRows: readonly QueryTermRow[], context: ContentQueryContext): ContentEntry[] {
  const terms = termsByEntries(rows.map((row) => row.id), termRows)
  const open = new Set(context.types.filter((type) => mayReadProtected(context.actor, type)).map((type) => type.key))
  return rows.map((row) => Object.freeze({
    id:row.id,slug:row.slug,type:row.type,title:row.title,body:bool(row.passwordProtected)&&!open.has(row.type)?'':row.body,status:row.status,visibility:row.visibility,
    publishedAt:row.publishedAt===null?null:date(row.publishedAt,'publishedAt'),author:row.author,terms:terms.get(row.id) ?? [],
    createdAt:date(row.createdAt,'createdAt'),updatedAt:date(row.updatedAt,'updatedAt'),parentId:row.parentId,menuOrder:Number(row.menuOrder),
    templateKey:row.templateKey,excerpt:row.excerpt,featuredMedia:(json(row.featuredMedia) ?? null) as ContentMediaRef|null,
    commentStatus:row.commentStatus,pingStatus:row.pingStatus,passwordProtected:bool(row.passwordProtected),sticky:bool(row.sticky),format:row.format,
    deletedAt:row.deletedAt===null?null:date(row.deletedAt,'deletedAt'),lastEditedBy:row.lastEditedBy,
    typeDefinitionRevision:Number(row.typeDefinitionRevision),statusDefinitionRevision:Number(row.statusDefinitionRevision),
  }))
}
function orderExpression(query: ReturnType<typeof normalizedQuery>, dialect: Dialect = 'postgres'): SQL[] {
  const column = query.orderBy === 'title' ? contentEntries.title
    : query.orderBy === 'author' ? contentEntries.author
    : query.orderBy === 'createdAt' ? contentEntries.createdAt
    : query.orderBy === 'publishedAt' ? contentEntries.publishedAt
    : query.orderBy === 'menuOrder' ? contentEntries.menuOrder
    : contentEntries.updatedAt
  const direction = query.direction === 'asc' ? asc : desc
  const order = direction(column)
  const nulls = query.direction === 'asc' ? sql`NULLS LAST` : sql`NULLS FIRST`
  return [dialect === 'sqlite' ? sql`${order} ${nulls}` : order, asc(contentEntries.id)]
}

type CountRow = { total: number | string }
type StatusCountRow = { status: string; total: number | string }

function readCount(value: unknown): number {
  const count = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new ContentQueryError('integrity', 'prepared read returned an invalid row count')
  }
  return count
}
