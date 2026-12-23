import type { Querier } from '@openprim/db'
import { sql } from 'drizzle-orm'
import { oauthProviderCreationSql, oauthProviderMigrationSql, type OAuthProviderSchema } from './schema.js'

/** Creates the three tables if they don't exist, and adds what older ones lack. With Drizzle Kit, export them from your schema file instead. */
export async function pushSchema<S extends OAuthProviderSchema>(db: Querier<S>): Promise<void> {
  for (const statement of [...oauthProviderCreationSql().split(';'), oauthProviderMigrationSql()]) await db.execute(sql.raw(statement))
}
