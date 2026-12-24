import type { Querier } from '@openprim/db'
import { createInTurn, isD1Client } from '@openprim/db/locking'
import type { PortableQuerier } from '@openprim/db/d1'
import { sql } from 'drizzle-orm'
import { jobsCreationSql, jobsD1Sql } from './schema.js'

const isOurs = () => sql`SELECT id, type, payload, status, scheduled_for, attempts, max_attempts, last_error, created_at, processed_at, failed_at
  FROM jobs LIMIT 0`

/**
 * Creates the `jobs` table and its index if they don't exist, on Postgres or D1. With Drizzle Kit, export `jobsTable` from your schema
 * file instead. Throws when your app has another table with this name.
 */
export async function pushSchema<S extends Record<string, unknown>>(db: PortableQuerier<S>): Promise<void> {
  const statements = isD1Client(db) ? jobsD1Sql().map((statement) => sql.raw(statement)) : jobsCreationSql().map((statement) => createInTurn(statement))
  for (const [index, statement] of statements.entries()) {
    await (db as Querier<S>).execute(statement)
    // Fails when a table with this name isn't ours, before it gets our index.
    if (index === 0) await (db as Querier<S>).execute(isOurs())
  }
}
