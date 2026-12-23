import type { Querier } from '@openprim/db'
import { isD1Client } from '@openprim/db/locking'
import type { PortableQuerier } from '@openprim/db/sqlite/d1'
import { sql } from 'drizzle-orm'
import { apiKeysCreationSql, apiKeysD1Sql, type ApiKeysSchema } from './schema.js'

/** Creates the `api_keys` table if it doesn't exist, on Postgres or D1. With Drizzle Kit, export `apiKeys` from your schema file instead. */
export async function pushSchema<S extends ApiKeysSchema>(db: PortableQuerier<S>): Promise<void> {
  for (const statement of isD1Client(db) ? apiKeysD1Sql() : [apiKeysCreationSql()]) await (db as Querier<S>).execute(sql.raw(statement))
}
