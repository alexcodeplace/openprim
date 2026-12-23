import type { Querier } from '@openprim/db'
import { sql } from 'drizzle-orm'
import { pushSchema as pushEngineSchema } from '../engine-better-auth/migrate.js'
import { betterAuthOidcMigrations, type betterAuthOidcSchema } from '../oidc-provider-better-auth-schema.js'

/** Creates the tables of the engine and of the provider if they don't exist, and brings older ones up to date. */
export async function pushSchema<S extends typeof betterAuthOidcSchema>(db: Querier<S>): Promise<void> {
  await pushEngineSchema(db)
  for (const statement of betterAuthOidcMigrations) await db.execute(sql.raw(statement))
}
