import type { Querier } from '@openprim/db'
import { createInTurn, isD1Client } from '@openprim/db/locking'
import type { PortableQuerier } from '@openprim/db/sqlite/d1'
import { sql } from 'drizzle-orm'
import { tenantsCreationSql, tenantsD1Sql, type TenantSchema } from './schema.js'

/** Creates the two tables if they don't exist, on Postgres or D1. With Drizzle Kit, export them from your schema file instead. */
export async function pushSchema<S extends TenantSchema>(db: PortableQuerier<S>): Promise<void> {
  const statements = isD1Client(db) ? tenantsD1Sql().map((statement) => sql.raw(statement)) : tenantsCreationSql().map((statement) => createInTurn(statement))
  for (const statement of statements) await (db as Querier<S>).execute(statement)
}
