import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'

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

/** Runs the queries that `onChange` returned, in the transaction of the change. */
export async function saveAlong(db: ContentSqlReader, queries: readonly SQLWrapper[] = []): Promise<void> {
  for (const query of queries) await db.execute(query)
}

/**
 * Until the transaction ends, nobody else changes the content types or statuses. Whoever writes entries of an import and whoever
 * changes a definition wait for each other, so that no entry stays behind on an old version. D1 checks this in its batch.
 */
export async function lockContentDefinitions(db: ContentSqlReader, kind: 'type' | 'status'): Promise<void> {
  if ('prepare' in db) return
  await db.execute(sql`SELECT key FROM ${sql.identifier(`content_${kind}_definitions`)} ORDER BY key FOR UPDATE`)
}

/**
 * For whoever writes entries. It lets others write too, but a change of a type or status waits until this transaction ends, and then it
 * takes the entry along. Ask for it before any entry is locked. D1 checks the definitions in its batch.
 */
export async function holdContentDefinitions(db: ContentSqlReader): Promise<void> {
  for (const kind of ['type', 'status']) await db.execute(sql`SELECT key FROM ${sql.identifier(`content_${kind}_definitions`)} ORDER BY key FOR SHARE`)
}

/** False for rows of an import that is not published yet. Nobody sees them until then. */
export function finishedImport(table: 'content_type_definitions' | 'content_status_definitions' | 'content_definition_versions' | 'content_entries' | 'content_terms' | 'content_revisions'): SQL {
  const session = sql.raw(`${table}.host_session_id`)
  return sql`(${session} IS NULL OR EXISTS (
    SELECT 1 FROM content_import_journal AS transfer WHERE transfer.host_session_id = ${session} AND transfer.state = 'published'
  ))`
}

/**
 * Entries say which revision of their type and status they have, and reads leave out an entry that says another one. So this
 * comes after every change of a definition. Without a key, it is for all of them.
 */
export function followDefinition(kind: 'type' | 'status', key?: string): SQL {
  const [column, revision, table] = [sql.raw(`content_entries.${kind}`), sql.identifier(`${kind}_definition_revision`), sql.identifier(`content_${kind}_definitions`)]
  return sql`UPDATE content_entries SET ${revision} = (SELECT d.current_revision FROM ${table} d WHERE d.key = ${column})
    WHERE EXISTS (SELECT 1 FROM ${table} d WHERE d.key = ${column} AND d.current_revision <> content_entries.${revision})
      ${key === undefined ? sql.empty() : sql`AND ${column} = ${key}`} AND ${finishedImport('content_entries')}`
}
