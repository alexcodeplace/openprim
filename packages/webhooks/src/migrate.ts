import type { Querier } from '@openprim/db'
import type { PortableQuerier } from '@openprim/db/d1'
import { createInTurn, isD1Client } from '@openprim/db/locking'
import { sql } from 'drizzle-orm'
import { webhooksD1Sql, webhooksPostgresSql, type WebhooksSchema } from './schema.js'

/** Creates the two tables if they don't exist, on Postgres or D1. With Drizzle Kit, export them from your schema file instead. */
export async function pushSchema<S extends WebhooksSchema>(db: PortableQuerier<S>): Promise<void> {
  const statements = isD1Client(db) ? webhooksD1Sql().map((statement) => sql.raw(statement)) : webhooksPostgresSql().map((statement) => createInTurn(statement))
  for (const statement of statements) await (db as Querier<S>).execute(statement)
}
