import type { Querier } from '@openprim/db'
import { sql } from 'drizzle-orm'
import { menusMigrationSql, type MenusSchema } from './schema.js'

/** Creates the two tables if they don't exist. With Drizzle Kit, export them from your schema file instead. */
export async function pushSchema<S extends MenusSchema>(db: Querier<S>): Promise<void> {
  for (const statement of menusMigrationSql().split(';')) if (statement.trim()) await db.execute(sql.raw(statement))
}
