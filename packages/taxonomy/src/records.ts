import { writeOnce } from '@openprim/db/one-write'
import { assertCan, type Actor } from '@openprim/util/actor'
import { sql } from 'drizzle-orm'
import { dialectOf, readRows, type SqlReader, type TaxonomyDb } from './db.js'
import { TermValidationError } from './errors.js'
import { MAX_KEY_LENGTH, readId, readText, toTerm, type TermRef } from './model.js'
import { asId, eachKey } from './rows.js'
import { assignedTerms, assignmentWrites, termsUnchanged } from './sql.js'

export interface SetTermsInput {
  /** What kind of record it is, such as `product`. */
  entityType: string
  entityId: string
  /** All terms that the record has from now on, of every taxonomy. An empty list takes them all away. */
  termIds: readonly string[]
}

/** Replaces the terms of one record. First check that this person may change the record, because this function can't know. */
export async function setTerms(db: TaxonomyDb, actor: Actor, input: SetTermsInput): Promise<void> {
  assertCan(actor, 'taxonomy.assign')
  const entityType = keyOf(input.entityType, 'entityType'), entityId = keyOf(input.entityId, 'entityId')
  const termIds = [...new Set(input.termIds.map((value) => {
    const id = readId(value)
    if (id === null) throw notTerms()
    return id
  }))]
  const dialect = dialectOf(db)
  await writeOnce(db, { lock: `@openprim/taxonomy:record ${JSON.stringify([entityType, entityId])}` }, async (reader) => {
    const wanted = sql`id IN (SELECT ${asId(dialect, sql`key`)} FROM ${eachKey(termIds)})`
    if (dialect === 'postgres') {
      // Waits for whoever deletes or merges one of these terms, or one that the record has. Then nobody can until this is saved.
      await readRows(reader, sql`SELECT id FROM taxonomy_terms WHERE ${wanted}
        OR id IN (SELECT term_id FROM taxonomy_assignments WHERE entity_type = ${entityType} AND entity_id = ${entityId}) ORDER BY id FOR KEY SHARE`)
    }
    const terms = await readRows<TermRef>(reader, sql`SELECT id, taxonomy, slug, name, parent_id AS "parentId", depth
      FROM taxonomy_terms WHERE ${wanted} AND NOT pending`)
    if (terms.length !== termIds.length) throw notTerms()
    return { result: undefined, checks: [termsUnchanged(dialect, terms)], writes: assignmentWrites(dialect, entityType, [{ id: entityId, termIds }]) }
  })
}

/** The terms of these records, by record id and in the order depth, name, id. A record without terms has an empty list. */
export async function termsOf(db: SqlReader, entityType: string, ids: readonly string[]): Promise<Map<string, TermRef[]>> {
  const found = new Map<string, TermRef[]>()
  for (const id of ids) found.set(id, [])
  if (found.size === 0) return found
  const rows = await readRows<TermRef & { recordId: string }>(db, sql`SELECT record_id AS "recordId", id, taxonomy, slug, name, parent_id AS "parentId", depth
    FROM ${assignedTerms(entityType)} AS term WHERE record_id IN (SELECT key FROM ${eachKey([...found.keys()])}) ORDER BY depth, name, id`)
  for (const row of rows) found.get(row.recordId)?.push(toTerm(row))
  return found
}

const notTerms = () => new TermValidationError('termIds', 'has an id that is not a term')

/** Not trimmed, because it has to be the id that the app looks for later. */
function keyOf(value: unknown, field: string): string {
  const key = readText(value, MAX_KEY_LENGTH)
  if (key === null || key !== value) throw new TermValidationError(field, `must be a text of at most ${MAX_KEY_LENGTH} characters, without spaces around it`)
  return key
}
