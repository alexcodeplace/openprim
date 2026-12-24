import { createInTurn, isD1Client } from '@openprim/db/locking'
import type { PortableQuerier } from '@openprim/db/d1'
import type { Querier } from '@openprim/db'
import { sql } from 'drizzle-orm'
import { taxonomyD1Sql, taxonomyMigrationSql, type TaxonomySchema } from './schema.js'

/** Creates the two tables if they don't exist, on Postgres or D1. With Drizzle Kit, export them from your schema file instead. */
export async function pushSchema<S extends TaxonomySchema>(db: PortableQuerier<S>): Promise<void> {
  const statements = isD1Client(db)
    ? taxonomyD1Sql().map((statement) => sql.raw(statement))
    : taxonomyMigrationSql().split(';').filter((statement) => statement.trim()).map(createInTurn)
  for (const statement of statements) await (db as Querier<S>).execute(statement)
}
