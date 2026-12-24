import { sql, type SQL } from 'drizzle-orm'
import type { TermRef } from './model.js'

/** D1 takes at most a hundred values in a query. */
function groupsOf<Item>(items: readonly Item[], size: number): readonly (readonly Item[])[] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size))
}
const listOf = (ids: readonly string[]): SQL => sql.join(ids.map((id) => sql`${id}`), sql`, `)

/** Parents have to come before their children. */
export function insertTerms(terms: readonly TermRef[]): readonly SQL[] {
  const now = new Date().toISOString()
  const row = ({ id, taxonomy, slug, name, parentId, depth }: TermRef) => sql`(${id}, ${taxonomy}, ${slug}, ${name}, ${parentId}, ${depth}, ${now})`
  return groupsOf(terms, 14).map((group) => sql`INSERT INTO taxonomy_terms (id, taxonomy, slug, name, parent_id, depth, created_at)
    VALUES ${sql.join(group.map(row), sql`, `)}`)
}

export const saveTerm = ({ id, slug, name, parentId, depth }: TermRef): SQL =>
  sql`UPDATE taxonomy_terms SET slug = ${slug}, name = ${name}, parent_id = ${parentId}, depth = ${depth} WHERE id = ${id}`

/** For terms of which nothing but the depth changes. */
export const saveDepths = (terms: readonly TermRef[]): readonly SQL[] => [...new Set(terms.map(({ depth }) => depth))].flatMap((depth) =>
  groupsOf(terms.filter((term) => term.depth === depth), 99).map((group) =>
    sql`UPDATE taxonomy_terms SET depth = ${depth} WHERE id IN (${listOf(group.map(({ id }) => id))})`))

/** Each of these terms gives its slug up, so that another one can have it. */
export const freeSlugs = (ids: readonly string[]): readonly SQL[] => groupsOf(ids, 100).map((group) =>
  sql`UPDATE taxonomy_terms SET slug = CAST(id AS text) WHERE id IN (${listOf(group)})`)
