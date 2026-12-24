import type { Querier } from '@openprim/db'
import { createInTurn, isD1Client } from '@openprim/db/locking'
import type { PortableQuerier } from '@openprim/db/sqlite/d1'
import { sql } from 'drizzle-orm'
import { apiKeysCreationSql, apiKeysD1Sql, type ApiKeysSchema } from './schema.js'

/** Creates the `api_keys` table if it doesn't exist, on Postgres or D1. With Drizzle Kit, export `apiKeys` from your schema file instead. */
export async function pushSchema<S extends ApiKeysSchema>(db: PortableQuerier<S>): Promise<void> {
  const statements = isD1Client(db) ? apiKeysD1Sql().map((statement) => sql.raw(statement)) : [createInTurn(apiKeysCreationSql())]
  for (const statement of statements) await (db as Querier<S>).execute(statement)
}
