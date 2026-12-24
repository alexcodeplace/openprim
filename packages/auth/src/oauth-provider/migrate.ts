import type { Querier } from '@openprim/db'
import { createInTurn, isD1Client } from '@openprim/db/locking'
import type { PortableQuerier } from '@openprim/db/sqlite/d1'
import { sql } from 'drizzle-orm'
import { oauthProviderCreationSql, oauthProviderD1Sql, oauthProviderMigrationSql, type OAuthProviderSchema } from './schema.js'

/**
 * Creates the three tables if they don't exist, on Postgres or D1, and adds what older ones lack. With Drizzle Kit, export them from your
 * schema file instead.
 */
export async function pushSchema<S extends OAuthProviderSchema>(client: PortableQuerier<S>): Promise<void> {
  const db = client as Querier<S>
  const onD1 = isD1Client(client)
  for (const statement of onD1 ? oauthProviderD1Sql() : oauthProviderCreationSql().split(';')) {
    await db.execute(onD1 ? sql.raw(statement) : createInTurn(statement))
    if (!statement.includes('IF NOT EXISTS oauth_codes')) continue
    // Fails when a table with this name isn't ours, before anything in it changes or refers to it.
    await db.execute(sql`SELECT id, client_id, redirect_uri, scope, code_challenge, code_challenge_method, code_hash, created_at, expires_at, used_at
      FROM oauth_codes LIMIT 0`)
  }
  // D1 never had the older tables.
  if (!onD1) await db.execute(sql.raw(oauthProviderMigrationSql()))
}
