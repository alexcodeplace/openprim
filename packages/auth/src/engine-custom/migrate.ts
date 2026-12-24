import type { Querier } from '@openprim/db'
import { createInTurn, isD1Client } from '@openprim/db/locking'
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

/** Fails when a table with this name isn't ours, before anything in it changes. */
const isOurs = () => sql`SELECT id, email, password_hash, session_version, roles, created_at FROM auth_users LIMIT 0`

/**
 * Creates the three tables if they don't exist, on Postgres or D1, and adds what older ones lack. With Drizzle Kit, export them from
 * your schema file instead.
 */
export async function pushSchema<S extends CustomAuthSchema>(db: PortableQuerier<S>): Promise<void> {
  if (isD1Client(db)) {
    for (const [index, statement] of customAuthD1Sql().entries()) {
      await db.execute(sql.raw(statement))
      // The first one makes auth_users, and the others refer to it.
      if (index === 0) await db.execute(isOurs())
    }
    // SQLite has no ADD COLUMN IF NOT EXISTS.
    for (const [table, column, type] of [['auth_users', 'status', "text NOT NULL DEFAULT 'active'"], ['user_sessions', 'unused_refresh_token_hash', 'text']] as const) {
      const columns = await db.execute<{ name: string }>(sql.raw(`PRAGMA table_info(${table})`))
      if (!columns.some(({ name }) => name === column)) await db.execute(sql.raw(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`))
    }
    return
  }
  const postgres = db as Querier<S>
  await postgres.execute(createInTurn(authUsersCreationSql()))
  await postgres.execute(isOurs())
  await postgres.execute(sql.raw(authUsersStatusMigrationSql()))
  for (const statement of [userSessionsCreationSql(), ...userSessionsIndexesSql(), serviceTokensCreationSql()]) {
    await postgres.execute(createInTurn(statement))
  }
  await postgres.execute(sql`ALTER TABLE user_sessions ADD COLUMN IF NOT EXISTS unused_refresh_token_hash text`)
}
