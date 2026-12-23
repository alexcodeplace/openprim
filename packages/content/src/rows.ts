import type { SQLWrapper } from 'drizzle-orm'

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
