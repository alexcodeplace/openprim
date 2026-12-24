import type { Dialect } from '@openprim/db'
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import type { TermRef } from './model.js'
import { asId, asRead, eachKey, eachOf, inParts } from './rows.js'

/**
 * The terms that records of one type have, as a table for `FROM` or `EXISTS`. It needs a name:
 * `FROM ${assignedTerms('product')} AS term WHERE term.record_id = …`.
 *
 * Its columns are `record_id`, which is a text, and `id`, `taxonomy`, `slug`, `name`, `parent_id` and `depth` of the term. On PostgreSQL,
 * compare an id that is a uuid as `CAST(products.id AS text)`.
 */
export function assignedTerms(entityType: string): SQL {
  return sql`(SELECT assignment.entity_id AS record_id, term.id, term.taxonomy, term.slug, term.name, term.parent_id, term.depth
    FROM taxonomy_assignments AS assignment JOIN taxonomy_terms AS term ON term.id = assignment.term_id
    WHERE assignment.entity_type = ${entityType} AND NOT term.pending)`
}

/** A record of yours, and all the terms that it has from now on. */
export interface RecordTerms {
  readonly id: string
  readonly termIds: readonly string[]
}

/**
 * Queries that replace the terms of these records. Run them in their order, in the write that saves the records. They take the terms of an
 * import that is not published yet, too, so check first what a person sends you.
 */
export function assignmentWrites(dialect: Dialect, entityType: string, records: readonly RecordTerms[]): readonly SQL[] {
  // Of a record that is here twice, the last one counts.
  const termsOf = new Map(records.map(({ id, termIds }) => [id, new Set(termIds)]))
  const pairs = [...termsOf].flatMap(([id, termIds]) => Array.from(termIds, (termId) => [id, termId]))
  return [
    ...inParts([...termsOf.keys()]).map((ids) => removeAssignments(entityType, ids)),
    ...inParts(pairs).map((part) => sql`INSERT INTO taxonomy_assignments (entity_type, entity_id, term_id)
      SELECT ${entityType}, given.value ->> 0, ${asId(dialect, sql`(given.value ->> 1)`)} FROM ${eachOf(part)} AS given WHERE true
      ON CONFLICT DO NOTHING`),
  ]
}

/**
 * A query that takes the terms away from records, or only those of one taxonomy. `records` is a list of ids, or a query that finds them.
 * When you delete the records too, run this one before that query stops finding them.
 */
export function removeAssignments(entityType: string, records: SQLWrapper | readonly string[], { taxonomy }: { taxonomy?: string } = {}): SQL {
  const ids = 'getSQL' in records ? records.getSQL() : sql`SELECT key FROM ${eachKey(records)}`
  return sql`WITH picked(id) AS (${ids}) DELETE FROM taxonomy_assignments
    WHERE entity_type = ${entityType} AND entity_id IN (SELECT CAST(picked.id AS text) FROM picked)${
      taxonomy === undefined ? sql.empty() : sql` AND term_id IN (SELECT id FROM taxonomy_terms WHERE taxonomy = ${taxonomy})`}`
}

/**
 * Holds while all of these terms are there as you read them, and published, unless you give one with `pending: true`. It does not notice a
 * new term. It is for `checks` in `writeOnce`, which D1 looks at. PostgreSQL does not, so there take the lock `termsLock` before you read them.
 */
export const termsUnchanged = (dialect: Dialect, terms: readonly (TermRef & { pending?: boolean })[]): SQL =>
  asRead(dialect, terms.map((term) => ({ ...term, pending: Boolean(term.pending) })))

/** The name of the lock for `writeOnce` under which the terms of a taxonomy change on PostgreSQL. While you have it, nobody else changes them. */
export const termsLock = (taxonomy: string): string => `@openprim/taxonomy:terms ${taxonomy}`
