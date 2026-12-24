import type { Querier } from '@openprim/db'
import { createInTurn, isD1Client } from '@openprim/db/locking'
import type { PortableQuerier } from '@openprim/db/sqlite/d1'
import { sql } from 'drizzle-orm'
import { jobsCreationSql, jobsD1Sql } from './schema.js'

/**
 * Creates the `jobs` table and its index if they don't exist, on Postgres or D1. With Drizzle Kit, export `jobsTable` from your schema
 * file instead.
 */
export async function pushSchema<S extends Record<string, unknown>>(db: PortableQuerier<S>): Promise<void> {
  const statements = isD1Client(db) ? jobsD1Sql().map((statement) => sql.raw(statement)) : jobsCreationSql().map((statement) => createInTurn(statement))
  for (const statement of statements) await (db as Querier<S>).execute(statement)
}
