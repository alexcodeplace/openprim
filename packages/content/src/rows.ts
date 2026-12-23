import { sql, type SQLWrapper } from 'drizzle-orm'

/** Anything that runs SQL: a client, or a transaction of one. */
export interface ContentSqlReader {
  execute(query: SQLWrapper): Promise<unknown>
}

/** In a transaction `execute` gives the rows themselves. A PostgreSQL client gives an object that has them. */
export async function readRows<Row extends Record<string, unknown>>(db: ContentSqlReader, query: SQLWrapper): Promise<readonly Row[]> {
  const result = await db.execute(query)
  const rows = Array.isArray(result) ? result : (result as { rows?: unknown } | null)?.rows
  if (!Array.isArray(rows)) throw new TypeError('execute() of the database client did not give any rows')
  return rows as Row[]
}

/**
 * Until the transaction ends, nobody else changes the content types or statuses. Whoever writes entries of an import and whoever
 * changes a definition wait for each other, so that no entry stays behind on an old version. D1 checks this in its batch.
 */
export async function lockContentDefinitions(db: ContentSqlReader, kind: 'type' | 'status'): Promise<void> {
  if ('prepare' in db) return
  await db.execute(sql`SELECT key FROM ${sql.identifier(`content_${kind}_definitions`)} ORDER BY key FOR UPDATE`)
}
