import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import { sql } from 'drizzle-orm'
import {
  authUsersCreationSql,
  authUsersStatusMigrationSql,
  serviceTokensCreationSql,
  userSessionsCreationSql,
  userSessionsIndexesSql,
  type CustomAuthSchema,
} from './schema.js'

/** Creates the three tables if they don't exist, and adds what older ones lack. With Drizzle Kit, export them from your schema file instead. */
export async function pushSchema<S extends CustomAuthSchema>(db: Querier<S>): Promise<void> {
  await db.execute(createInTurn(authUsersCreationSql()))
  // Fails when a table with this name isn't ours, before anything in it changes.
  await db.execute(sql`SELECT id, email, password_hash, session_version, roles, created_at FROM auth_users LIMIT 0`)
  await db.execute(sql.raw(authUsersStatusMigrationSql()))
  for (const statement of [userSessionsCreationSql(), ...userSessionsIndexesSql(), serviceTokensCreationSql()]) await db.execute(createInTurn(statement))
}
