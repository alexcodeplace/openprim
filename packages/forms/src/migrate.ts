import type { Querier } from '@openprim/db'
import { createInTurn, isD1Client } from '@openprim/db/locking'
import type { PortableQuerier } from '@openprim/db/sqlite/d1'
import { sql } from 'drizzle-orm'
import { formsD1Sql, formsTableSql, type FormsSchema } from './schema.js'

/** Creates the `form_submissions` table if it doesn't exist, on Postgres or D1. With Drizzle Kit, export the table from your schema file instead. */
export async function pushSchema<S extends FormsSchema>(db: PortableQuerier<S>): Promise<void> {
  const statements = isD1Client(db)
    ? formsD1Sql().map((statement) => sql.raw(statement))
    : formsTableSql().split(';').filter((statement) => statement.trim()).map(createInTurn)
  for (const statement of statements) await (db as Querier<S>).execute(statement)
}
