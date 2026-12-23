import type { Querier } from '@openprim/db'
import { isD1Client } from '@openprim/db/locking'
import type { PortableQuerier } from '@openprim/db/sqlite/d1'
import { sql } from 'drizzle-orm'
import {
  authUsersCreationSql,
  authUsersStatusMigrationSql,
  customAuthD1Sql,
  serviceTokensCreationSql,
  userSessionsCreationSql,
  userSessionsIndexesSql,
  type CustomAuthSchema,
} from './schema.js'

/**
 * Creates the three tables if they don't exist, on Postgres or D1, and adds what older ones lack. With Drizzle Kit, export them from
 * your schema file instead.
 */
export async function pushSchema<S extends CustomAuthSchema>(db: PortableQuerier<S>): Promise<void> {
  if (isD1Client(db)) {
    for (const statement of customAuthD1Sql()) await db.execute(sql.raw(statement))
    // SQLite has no ADD COLUMN IF NOT EXISTS.
    const columns = await db.execute<{ name: string }>(sql`PRAGMA table_info(auth_users)`)
    if (!columns.some(({ name }) => name === 'status')) await db.execute(sql`ALTER TABLE auth_users ADD COLUMN status text NOT NULL DEFAULT 'active'`)
    return
  }
  const statements = [
    authUsersCreationSql(), authUsersStatusMigrationSql(),
    userSessionsCreationSql(), ...userSessionsIndexesSql(),
    serviceTokensCreationSql(),
  ]
  for (const statement of statements) await (db as Querier<S>).execute(sql.raw(statement))
}
