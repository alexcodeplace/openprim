import type { Querier } from '@openprim/db'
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
  const statements = [
    authUsersCreationSql(), authUsersStatusMigrationSql(),
    userSessionsCreationSql(), ...userSessionsIndexesSql(),
    serviceTokensCreationSql(),
  ]
  for (const statement of statements) await db.execute(sql.raw(statement))
}
