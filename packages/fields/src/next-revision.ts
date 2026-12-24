import { sql } from 'drizzle-orm'
import { rowsOf, type Reader } from './one-write.js'

/** The number of the next version. An import can have brought versions after the current one, and a deleted definition leaves its own. */
export async function nextRevision(db: Reader, kind: 'group' | 'block', key: string): Promise<number> {
  const versions = kind === 'group' ? sql`field_definition_versions WHERE group_key = ${key}` : sql`field_block_definition_versions WHERE block_key = ${key}`
  const [last] = rowsOf<{ revision: number | string | null }>(await db.execute(sql`SELECT MAX(revision) AS revision FROM ${versions}`))
  return Number(last?.revision ?? 0) + 1
}
