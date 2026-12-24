import { isD1Client } from '@openprim/db/locking'
import { writeOnce } from '@openprim/db/one-write'
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import { assertCan, type Actor } from '@openprim/util/actor'
import { UUID_RE, type TermRef } from './model.js'
import type { Reader } from './one-write.js'
import type { ContentDb } from './query.js'
import { finishedImport, readRows, type ContentSqlReader } from './rows.js'

export type { Actor } from '@openprim/util/actor'
export type { TermRef } from './model.js'

export const MAX_TERM_DEPTH = 6

export class TermConflictError extends Error {
  get publicError() { return { code: 'TERM_ADDRESS_TAKEN', status: 409 } }
  override readonly name = 'TermConflictError'
  constructor(
    readonly taxonomy: string,
    readonly slug: string,
    readonly parentId: string | null,
  ) {
    super(`term slug conflict: taxonomy=${taxonomy} slug=${slug} parentId=${parentId ?? 'root'}`)
  }
}

export class TermCycleError extends Error {
  get publicError() { return { code: 'TERM_INVALID', status: 422 } }
  override readonly name = 'TermCycleError'
  constructor(readonly termId: string, readonly newParentId: string) {
    super(`term move would create cycle: term=${termId} newParent=${newParentId}`)
  }
}

export class TermHasChildrenError extends Error {
  get publicError() { return { code: 'TERM_HAS_CHILDREN', status: 409 } }
  override readonly name = 'TermHasChildrenError'
  constructor(readonly termId: string) {
    super(`term has children: id=${termId}`)
  }
}

export class TermNotFoundError extends Error {
  get publicError() { return { code: 'TERM_NOT_FOUND', status: 404 } }
  override readonly name = 'TermNotFoundError'
  constructor(readonly selector: string) {
    super(`term not found: ${selector}`)
  }
}

export class TermValidationError extends Error {
  get publicError() { return { code: 'TERM_INVALID', status: 422 } }
  override readonly name = 'TermValidationError'
  constructor(
    readonly field: string,
    readonly detail: string,
  ) {
    super(`term invalid: ${field} — ${detail}`)
  }
}

export interface TermChange {
  readonly action: 'term.created' | 'term.updated' | 'term.removed'
  readonly type: string
  readonly id: string
  readonly userId: string
  readonly at: Date
  readonly before: TermRef | null
  readonly after: TermRef | null
}
export interface TermChangeOptions {
  /** Returns queries of yours, and does nothing else, as in `ChangeOptions`. They are saved together with the change, or not at all. */
  onChange?(change: TermChange): readonly SQLWrapper[]
}

async function readTerms(db: ContentSqlReader, taxonomy: string): Promise<TermRef[]> {
  const rows = await readRows<TermRef & { depth: number | string }>(db, sql`SELECT id, taxonomy, slug, name, parent_id AS "parentId", depth
    FROM content_terms WHERE taxonomy = ${taxonomy} AND ${finishedImport('content_terms')} ORDER BY depth, name, id`)
  return rows.map(({ id, slug, name, parentId, depth }) => ({ id, taxonomy, slug, name, parentId, depth: Number(depth) }))
}

/** All terms of a taxonomy, such as `category`, parents before their children. */
export function listTerms(db: ContentDb, taxonomy: string): Promise<TermRef[]> {
  return readTerms(db, taxonomy)
}

export async function createTerm(
  db: ContentDb, actor: Actor, input: { taxonomy: string; slug: string; name: string; parentId?: string | null }, options: TermChangeOptions = {},
): Promise<TermRef> {
  assertCan(actor, 'content.manageTerms')
  const taxonomy = required(input.taxonomy, 'taxonomy'), parentId = input.parentId ?? null
  const wanted = { id: crypto.randomUUID(), taxonomy, slug: required(input.slug, 'slug'), name: required(input.name, 'name'), parentId }
  return change(db, taxonomy, (terms) => {
    const after: TermRef = { ...wanted, depth: placeOf(wanted, terms) }
    return {
      result: after,
      writes: [
        sql`INSERT INTO content_terms (id, taxonomy, slug, name, parent_id, depth, created_at)
          VALUES (${after.id}, ${taxonomy}, ${after.slug}, ${after.name}, ${parentId}, ${after.depth}, ${new Date().toISOString()})`,
        ...tell(options, 'term.created', actor, null, after),
      ],
    }
  })
}

/** Renames a term, or moves it below another one. What is below it moves along. `parentId: null` puts it at the top. */
export async function updateTerm(
  db: ContentDb, actor: Actor, id: string, patch: { slug?: string; name?: string; parentId?: string | null }, options: TermChangeOptions = {},
): Promise<TermRef> {
  assertCan(actor, 'content.manageTerms')
  return change(db, await taxonomyOf(db, id), (terms) => {
    const before = termIn(terms, id)
    const wanted = {
      ...before,
      ...(patch.slug === undefined ? {} : { slug: required(patch.slug, 'slug') }),
      ...(patch.name === undefined ? {} : { name: required(patch.name, 'name') }),
      ...(patch.parentId === undefined ? {} : { parentId: patch.parentId }),
    }
    const below = descendants(terms, id)
    if (wanted.parentId !== null && (wanted.parentId === id || below.some((term) => term.id === wanted.parentId))) throw new TermCycleError(id, wanted.parentId)
    const after: TermRef = { ...wanted, depth: placeOf(wanted, terms) }
    const down = after.depth - before.depth
    if (Math.max(...below.map(({ depth }) => depth), 0) + down > MAX_TERM_DEPTH) throw new TermValidationError('depth', `exceeds max depth ${MAX_TERM_DEPTH}`)
    return {
      result: after,
      writes: [
        sql`UPDATE content_terms SET slug = ${after.slug}, name = ${after.name}, parent_id = ${after.parentId}, depth = ${after.depth} WHERE id = ${id}`,
        ...(down === 0 ? [] : groups(below.map((term) => term.id)).map((ids) => sql`UPDATE content_terms SET depth = depth + ${down} WHERE id IN (${ids})`)),
        ...tell(options, 'term.updated', actor, before, after),
      ],
    }
  })
}

/** Deletes a term that has no others below it, and takes it off its entries. */
export async function deleteTerm(db: ContentDb, actor: Actor, id: string, options: TermChangeOptions = {}): Promise<void> {
  assertCan(actor, 'content.manageTerms')
  await change(db, await taxonomyOf(db, id), (terms) => {
    const before = termIn(terms, id)
    if (terms.some(({ parentId }) => parentId === id)) throw new TermHasChildrenError(id)
    return {
      result: undefined,
      writes: [
        sql`DELETE FROM content_entry_terms WHERE term_id = ${id}`,
        sql`DELETE FROM content_terms WHERE id = ${id}`,
        ...tell(options, 'term.removed', actor, before, null),
      ],
    }
  })
}

/** Changes of one taxonomy take turns, so that two of them can't make a circle. */
function change<T>(db: ContentDb, taxonomy: string, plan: (terms: TermRef[]) => { result: T; writes: readonly SQLWrapper[] }): Promise<T> {
  return writeOnce(db, { lock: `@openprim/content:terms ${taxonomy}` }, async (reader: Reader) => {
    const terms = await readTerms(reader, taxonomy)
    const { result, writes } = plan(terms)
    return { result, writes, checks: isD1Client(db) ? [stillThere(taxonomy, terms)] : [] }
  })
}

/** For D1. The terms are the ones that the plan was made with. */
const stillThere = (taxonomy: string, terms: readonly TermRef[]): SQL => sql`(SELECT COUNT(*) FROM content_terms WHERE taxonomy = ${taxonomy} AND ${finishedImport('content_terms')}) = ${terms.length}
  AND NOT EXISTS (SELECT id, slug, COALESCE(parent_id, ''), depth FROM content_terms WHERE taxonomy = ${taxonomy} AND ${finishedImport('content_terms')}
    EXCEPT SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]')
      FROM json_each(${JSON.stringify(terms.map(({ id, slug, parentId, depth }) => [id, slug, parentId ?? '', depth]))}))`

async function taxonomyOf(db: ContentDb, id: string): Promise<string> {
  const [row] = UUID_RE.test(id) ? await readRows<{ taxonomy: string }>(db, sql`SELECT taxonomy FROM content_terms WHERE id = ${id}`) : []
  if (!row) throw new TermNotFoundError(`id=${id}`)
  return row.taxonomy
}

function termIn(terms: readonly TermRef[], id: string): TermRef {
  const term = terms.find((candidate) => candidate.id === id)
  if (!term) throw new TermNotFoundError(`id=${id}`)
  return term
}

/** How deep it would be. Throws when it can't be there. */
function placeOf({ id, taxonomy, slug, parentId }: Omit<TermRef, 'depth' | 'name'>, terms: readonly TermRef[]): number {
  if (terms.some((other) => other.id !== id && other.slug === slug && other.parentId === parentId)) throw new TermConflictError(taxonomy, slug, parentId)
  if (parentId === null) return 0
  const parent = terms.find((other) => other.id === parentId)
  if (!parent) throw new TermValidationError('parentId', 'is not a term of this taxonomy')
  if (parent.depth + 1 > MAX_TERM_DEPTH) throw new TermValidationError('depth', `exceeds max depth ${MAX_TERM_DEPTH}`)
  return parent.depth + 1
}

function descendants(terms: readonly TermRef[], id: string): TermRef[] {
  const children = terms.filter(({ parentId }) => parentId === id)
  return children.flatMap((child) => [child, ...descendants(terms, child.id)])
}

/** D1 takes at most 100 values in a statement. */
function groups(ids: readonly string[], size = 90): SQL[] {
  return ids.length === 0 ? [] : [sql.join(ids.slice(0, size).map((id) => sql`${id}`), sql`, `), ...groups(ids.slice(size), size)]
}

function required(value: unknown, field: string): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) throw new TermValidationError(field, 'required')
  return text
}

function tell({ onChange }: TermChangeOptions, action: TermChange['action'], { userId }: Actor, before: TermRef | null, after: TermRef | null): readonly SQLWrapper[] {
  const { taxonomy: type, id } = (after ?? before)!
  return onChange?.({ action, type, id, userId, at: new Date(), before, after }) ?? []
}
