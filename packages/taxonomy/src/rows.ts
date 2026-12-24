import type { Dialect } from '@openprim/db'
import { sql, type SQL } from 'drizzle-orm'
import type { StoredTerm } from './model.js'

/** D1 takes at most 2,000,000 bytes for a value. A character of this many has three at most. */
const PART_LENGTH = 600_000

/** Rows that fit into one value together, because a query of D1 takes at most a hundred values. */
export function inParts<Row>(rows: readonly Row[]): readonly (readonly Row[])[] {
  const parts: Row[][] = []
  let length = Infinity
  for (const row of rows) {
    const added = JSON.stringify(row).length + 12 // with its number in front of it
    if (length + added > PART_LENGTH) {
      parts.push([])
      length = 0
    }
    parts.at(-1)!.push(row)
    length += added
  }
  return parts
}

/** A table with the columns `key` and `value`. Both databases read an object with `json_each`, but only SQLite a list. */
export const eachOf = (rows: readonly unknown[]): SQL => sql`json_each(${JSON.stringify({ ...rows })})`

/** The same with the texts as `key`. */
export const eachKey = (keys: readonly string[]): SQL => sql`json_each(${JSON.stringify(Object.fromEntries(keys.map((key) => [key, 1])))})`

/** A text as the id of a term. Not for D1, because SQLite would make a number of it. */
export const asId = (dialect: Dialect, text: SQL): SQL => (dialect === 'postgres' ? sql`CAST(${text} AS uuid)` : text)

/** Holds while all of these terms are there, as they were read. */
export function asRead(dialect: Dialect, terms: readonly StoredTerm[]): SQL {
  const rows = terms.map(({ id, taxonomy, slug, name, parentId, depth, pending }) => [id, taxonomy, slug, name, parentId, depth, pending ? 1 : 0])
  const parts = inParts(rows).map((part) => sql`NOT EXISTS (SELECT 1 FROM ${eachOf(part)} AS seen WHERE NOT EXISTS (
    SELECT 1 FROM taxonomy_terms AS term
    WHERE term.id = ${asId(dialect, sql`(seen.value ->> 0)`)} AND term.taxonomy = (seen.value ->> 1) AND term.slug = (seen.value ->> 2) AND term.name = (seen.value ->> 3)
      AND term.parent_id IS NOT DISTINCT FROM ${asId(dialect, sql`(seen.value ->> 4)`)} AND term.depth = CAST(seen.value ->> 5 AS integer)
      AND (CASE WHEN term.pending THEN 1 ELSE 0 END) = CAST(seen.value ->> 6 AS integer)))`)
  return sql`(${sql.join([sql`true`, ...parts], sql` AND `)})`
}
