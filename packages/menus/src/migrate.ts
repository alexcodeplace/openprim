import { isD1Client } from '@openprim/db/locking'
import type { PortableQuerier } from '@openprim/db/sqlite/d1'
import type { Querier } from '@openprim/db'
import { sql } from 'drizzle-orm'
import { menusD1Sql, menusMigrationSql, type MenusSchema } from './schema.js'

/** Creates the two tables if they don't exist, on Postgres or D1. With Drizzle Kit, export them from your schema file instead. */
export async function pushSchema<S extends MenusSchema>(db: PortableQuerier<S>): Promise<void> {
  const statements = isD1Client(db) ? menusD1Sql() : menusMigrationSql().split(';').filter((statement) => statement.trim())
  for (const statement of statements) await (db as Querier<S>).execute(sql.raw(statement))
}
