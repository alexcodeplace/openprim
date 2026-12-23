import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import { sql } from 'drizzle-orm'
import { oauthProviderCreationSql, oauthProviderMigrationSql, type OAuthProviderSchema } from './schema.js'

/** Creates the three tables if they don't exist, and adds what older ones lack. With Drizzle Kit, export them from your schema file instead. */
export async function pushSchema<S extends OAuthProviderSchema>(db: Querier<S>): Promise<void> {
  for (const statement of oauthProviderCreationSql().split(';')) {
    await db.execute(createInTurn(statement))
    if (!statement.includes('IF NOT EXISTS oauth_codes')) continue
    // Fails when a table with this name isn't ours, before anything in it changes or refers to it.
    await db.execute(sql`SELECT id, client_id, redirect_uri, scope, code_challenge, code_challenge_method, code_hash, created_at, expires_at, used_at
      FROM oauth_codes LIMIT 0`)
  }
  await db.execute(sql.raw(oauthProviderMigrationSql()))
}
