import { writeOnce } from '@openprim/db/one-write'
import { assertCan, type Actor } from '@openprim/util/actor'
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import { dialectOf, readRows, type SqlReader, type TaxonomyDb } from './db.js'
import { TermConflictError, TermCycleError, TermHasChildrenError, TermNotFoundError, TermValidationError } from './errors.js'
import { depthIn, MAX_KEY_LENGTH, MAX_TERM_DEPTH, readId, readText, toTerm, type StoredTerm, type TermRef } from './model.js'
import { asRead } from './rows.js'
import { termsLock } from './sql.js'
import { freeSlugs, insertTerms, saveDepths, saveTerm } from './term-writes.js'

export interface TermChange {
  readonly action: 'term.created' | 'term.updated' | 'term.removed'
  /** The taxonomy of the term. */
  readonly type: string
  readonly id: string
  readonly userId: string
  readonly at: Date
  readonly before: TermRef | null
  readonly after: TermRef | null
}

export interface TermChangeOptions {
  /**
   * Returns queries of yours, for example for an audit log. They are saved together with the change, or not at all. It is called once for
   * each term that changes, and a term that only gets another depth is one of them. Do nothing else in it: D1 asks again when somebody
   * else was faster.
   */
  onChange?(change: TermChange): readonly SQLWrapper[]
}

export interface DeleteTermOptions extends TermChangeOptions {
  /** What happens to the terms right below it. `refuse` keeps the term as long as there are some. `moveUp` gives them its parent. */
  children?: 'refuse' | 'moveUp'
}

/** All terms of a taxonomy, such as `category`, parents before their children, and then by name. */
export async function listTerms(db: SqlReader, taxonomy: string): Promise<TermRef[]> {
  return (await readTerms(db, taxonomy)).filter(({ pending }) => !pending).map(toTerm)
}

export async function createTerm(
  db: TaxonomyDb, actor: Actor, input: { taxonomy: string; slug: string; name: string; parentId?: string | null }, options: TermChangeOptions = {},
): Promise<TermRef> {
  assertCan(actor, 'taxonomy.manage')
  const taxonomy = required(input.taxonomy, 'taxonomy', MAX_KEY_LENGTH)
  const slug = required(input.slug, 'slug', MAX_KEY_LENGTH), name = required(input.name, 'name')
  const term: StoredTerm = { id: crypto.randomUUID(), taxonomy, slug, name, parentId: parentIdOf(input.parentId), depth: 0, pending: false }
  return changeTerms(db, actor, taxonomy, options, (terms) => {
    if (term.parentId !== null) termOf(terms, term.parentId, 'parentId')
    const after = placed([...terms, term], new Set([term.id]))
    const result = toTerm(termIn(after, term.id))
    return { result, after, writes: insertTerms([result]) }
  })
}

/** Renames a term, or moves it below another one. What is below it moves along. `parentId: null` puts it at the top. */
export async function updateTerm(
  db: TaxonomyDb, actor: Actor, id: string, patch: { slug?: string; name?: string; parentId?: string | null }, options: TermChangeOptions = {},
): Promise<TermRef> {
  assertCan(actor, 'taxonomy.manage')
  const slug = patch.slug === undefined ? undefined : required(patch.slug, 'slug', MAX_KEY_LENGTH)
  const name = patch.name === undefined ? undefined : required(patch.name, 'name')
  const parentId = patch.parentId === undefined ? undefined : parentIdOf(patch.parentId)
  const found = await find(db, id)
  return changeTerms(db, actor, found.taxonomy, options, (terms) => {
    const before = termIn(terms, found.id)
    if (typeof parentId === 'string') {
      termOf(terms, parentId, 'parentId')
      if (isWithin(terms, parentId, found.id)) throw new TermCycleError(found.id, parentId)
    }
    const wanted = { ...before, slug: slug ?? before.slug, name: name ?? before.name, parentId: parentId === undefined ? before.parentId : parentId }
    const after = placed(terms.map((term) => (term.id === found.id ? wanted : term)), new Set([found.id]))
    const result = toTerm(termIn(after, found.id))
    return { result, after, writes: [saveTerm(result)] }
  })
}

/** Deletes a term, and takes it off its records. */
export async function deleteTerm(db: TaxonomyDb, actor: Actor, id: string, options: DeleteTermOptions = {}): Promise<void> {
  assertCan(actor, 'taxonomy.manage')
  const found = await find(db, id)
  await changeTerms(db, actor, found.taxonomy, options, (terms) => {
    const { parentId } = termIn(terms, found.id)
    if (options.children !== 'moveUp' && terms.some((term) => term.parentId === found.id)) throw new TermHasChildrenError(found.id)
    return { result: undefined, ...withoutTerm(terms, found.id, parentId) }
  })
}

/**
 * Makes one term of two. The records and the children of `id` go to `intoId`, which stays as it is, and `id` is deleted. A record that has
 * both terms keeps one assignment.
 */
export async function mergeTerm(db: TaxonomyDb, actor: Actor, id: string, intoId: string, options: TermChangeOptions = {}): Promise<TermRef> {
  assertCan(actor, 'taxonomy.manage')
  const into = readId(intoId)
  if (into === null) throw notHere('intoId')
  const found = await find(db, id)
  return changeTerms(db, actor, found.taxonomy, options, (terms) => {
    termIn(terms, found.id)
    const kept = termOf(terms, into, 'intoId')
    if (isWithin(terms, into, found.id)) throw new TermCycleError(found.id, into)
    const { after, writes } = withoutTerm(terms, found.id, into)
    return {
      result: toTerm(kept),
      after,
      writes: [
        // Waits for whoever gives a record one of the two terms right now. Otherwise the record would lose it with the deletion.
        ...(dialectOf(db) === 'postgres' ? [sql`SELECT id FROM taxonomy_terms WHERE id IN (${found.id}, ${into}) ORDER BY id FOR UPDATE`] : []),
        sql`UPDATE taxonomy_assignments SET term_id = ${into} WHERE term_id = ${found.id} AND NOT EXISTS (
          SELECT 1 FROM taxonomy_assignments AS other WHERE other.term_id = ${into}
            AND other.entity_type = taxonomy_assignments.entity_type AND other.entity_id = taxonomy_assignments.entity_id)`,
        ...writes,
      ],
    }
  })
}

export interface CountTermsInput {
  taxonomy: string
  entityType: string
  /** A query of the record ids that count, such as those of published posts. Left out, all of them do. */
  among?: SQLWrapper
}

/** How many records have each term of a taxonomy, by term id. It is 0 for a term that none has. Records of the terms below it do not count. */
export async function countTerms(db: SqlReader, { taxonomy, entityType, among }: CountTermsInput): Promise<Map<string, number>> {
  const rows = await readRows<{ id: string; records: number | string }>(db, sql`${among ? sql`WITH picked(id) AS (${among.getSQL()}) ` : sql.empty()}SELECT term.id, COUNT(assignment.entity_id) AS records
    FROM taxonomy_terms AS term LEFT JOIN taxonomy_assignments AS assignment ON assignment.term_id = term.id AND assignment.entity_type = ${entityType}
      ${among ? sql`AND assignment.entity_id IN (SELECT CAST(picked.id AS text) FROM picked)` : sql.empty()}
    WHERE term.taxonomy = ${taxonomy} AND NOT term.pending GROUP BY term.id`)
  return new Map(rows.map(({ id, records }) => [id, Number(records)]))
}

interface Planned<T> {
  readonly result: T
  /** All terms of the taxonomy as they are afterwards. */
  readonly after: readonly StoredTerm[]
  /** Everything but the new depth of terms that only move along. */
  readonly writes: readonly SQL[]
}

/**
 * Changes of one taxonomy take turns, so that two of them can't make a circle. PostgreSQL holds a lock. On D1, the batch with the changes
 * first checks that the terms are the ones that the plan was made with. The plan also gets the pending terms, because they have an
 * address and a parent like all others.
 */
function changeTerms<T>(db: TaxonomyDb, actor: Actor, taxonomy: string, { onChange }: TermChangeOptions, plan: (terms: readonly StoredTerm[]) => Planned<T>): Promise<T> {
  return writeOnce(db, { lock: termsLock(taxonomy) }, async (reader) => {
    const terms = await readTerms(reader, taxonomy)
    const { result, after, writes } = plan(terms)
    const before = new Map(terms.map((term) => [term.id, term])), left = new Set(after.map(({ id }) => id))
    const at = new Date()
    const tell = (action: TermChange['action'], was: StoredTerm | undefined, is: StoredTerm | undefined): readonly SQLWrapper[] => {
      const term = is ?? was
      if (!onChange || !term || term.pending) return []
      return onChange({ action, type: taxonomy, id: term.id, userId: actor.userId, at, before: was ? toTerm(was) : null, after: is ? toTerm(is) : null })
    }
    return {
      result,
      checks: dialectOf(db) === 'sqlite'
        ? [asRead('sqlite', terms), sql`(SELECT COUNT(*) FROM taxonomy_terms WHERE taxonomy = ${taxonomy}) = ${terms.length}`]
        : [],
      writes: [
        ...writes,
        ...saveDepths(after.filter(({ id, depth }) => before.has(id) && before.get(id)!.depth !== depth)),
        ...after.flatMap((is) => {
          const was = before.get(is.id)
          return was && isSame(was, is) ? [] : tell(was ? 'term.updated' : 'term.created', was, is)
        }),
        ...terms.filter(({ id }) => !left.has(id)).flatMap((was) => tell('term.removed', was, undefined)),
      ],
    }
  })
}

const isSame = (a: TermRef, b: TermRef): boolean => a.slug === b.slug && a.name === b.name && a.parentId === b.parentId && a.depth === b.depth

/** The pending ones too. */
async function readTerms(db: SqlReader, taxonomy: string): Promise<StoredTerm[]> {
  // D1 has 0 and 1 for `pending`.
  const rows = await readRows<TermRef & { pending: unknown }>(db, sql`SELECT id, taxonomy, slug, name, parent_id AS "parentId", depth, pending
    FROM taxonomy_terms WHERE taxonomy = ${taxonomy} ORDER BY depth, name, id`)
  return rows.map((row) => ({ ...toTerm(row), pending: Boolean(row.pending) }))
}

/** Its id as the database has it, and its taxonomy, which never changes. */
async function find(db: TaxonomyDb, wanted: string): Promise<{ id: string; taxonomy: string }> {
  const id = readId(wanted)
  const [row] = id === null ? [] : await readRows<{ taxonomy: string }>(db, sql`SELECT taxonomy FROM taxonomy_terms WHERE id = ${id} AND NOT pending`)
  if (id === null || !row) throw new TermNotFoundError(wanted)
  return { id, taxonomy: row.taxonomy }
}

function termIn(terms: readonly StoredTerm[], id: string): StoredTerm {
  const term = terms.find((candidate) => candidate.id === id && !candidate.pending)
  if (!term) throw new TermNotFoundError(id)
  return term
}

/** For the id of another term in the input. */
function termOf(terms: readonly StoredTerm[], id: string, field: string): StoredTerm {
  const term = terms.find((candidate) => candidate.id === id && !candidate.pending)
  if (!term) throw notHere(field)
  return term
}

const notHere = (field: string) => new TermValidationError(field, 'is not a term of this taxonomy')

function parentIdOf(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const id = readId(value)
  if (id === null) throw notHere('parentId')
  return id
}

function required(value: unknown, field: string, max?: number): string {
  const text = readText(value, max)
  if (text === null) throw new TermValidationError(field, `must be a text${max === undefined ? '' : ` of at most ${max} characters`}`)
  return text
}

/** Whether a term is another one, or somewhere below it. */
function isWithin(terms: readonly StoredTerm[], id: string, other: string): boolean {
  const parents = new Map(terms.map((term) => [term.id, term.parentId]))
  for (let at: string | null = id, steps = 0; at !== null && steps <= terms.length; steps++) {
    if (at === other) return true
    at = parents.get(at) ?? null
  }
  return false
}

/** The terms with the depth that they get. Throws when one of `moved`, or what is below it, can't be where it is now. */
function placed(terms: readonly StoredTerm[], moved: ReadonlySet<string>): StoredTerm[] {
  for (const { id, taxonomy, slug, parentId } of terms) {
    if (moved.has(id) && terms.some((other) => other.id !== id && other.slug === slug && other.parentId === parentId)) throw new TermConflictError(taxonomy, slug, parentId)
  }
  const depthOf = depthIn(terms)
  return terms.map((term) => {
    const depth = depthOf(term)
    if (depth > MAX_TERM_DEPTH && depth > term.depth) throw new TermValidationError('depth', `exceeds max depth ${MAX_TERM_DEPTH}`)
    return { ...term, depth }
  })
}

/** Deletes a term, and puts what is right below it below `parentId`. Its assignments go with it. */
function withoutTerm(terms: readonly StoredTerm[], id: string, parentId: string | null): Omit<Planned<never>, 'result'> {
  const children = new Set(terms.filter((term) => term.parentId === id).map((term) => term.id))
  return {
    after: placed(terms.filter((term) => term.id !== id).map((term) => (children.has(term.id) ? { ...term, parentId } : term)), children),
    writes: [
      // A child can have the same slug, and take its place.
      ...(children.size === 0 ? [] : [...freeSlugs([id]), sql`UPDATE taxonomy_terms SET parent_id = ${parentId} WHERE parent_id = ${id}`]),
      sql`DELETE FROM taxonomy_terms WHERE id = ${id}`,
    ],
  }
}
