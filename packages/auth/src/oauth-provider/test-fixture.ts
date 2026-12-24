import { sha256 } from '@openprim/util/crypto'
import { PGlite } from '@electric-sql/pglite'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import type { TransactionalDatabase } from '@openprim/db'
import { oauthClients, oauthCodes, oauthProviderCreationSql, oauthProviderMigrationSql, oauthProviderSchema, oauthTokens } from './schema.js'
import { registerClient } from './index.js'

export type TestDb = TransactionalDatabase<typeof oauthProviderSchema>

export async function createTestDb(): Promise<TestDb> {
  const client = new PGlite()
  const db = drizzle(client, { schema: oauthProviderSchema }) as unknown as TestDb

  await client.exec(oauthProviderCreationSql())

  return db
}

export async function createLegacyTestDb(): Promise<TestDb> {
  const client = new PGlite()
  const db = drizzle(client, { schema: oauthProviderSchema }) as unknown as TestDb

  await client.exec(`CREATE TABLE oauth_clients (
    id text PRIMARY KEY,
    name text NOT NULL,
    redirect_uris text NOT NULL,
    scopes text NOT NULL,
    confidential boolean NOT NULL DEFAULT false,
    client_secret_hash text,
    created_at timestamptz NOT NULL
  );
  CREATE TABLE oauth_codes (
    id text PRIMARY KEY,
    client_id text NOT NULL REFERENCES oauth_clients(id),
    redirect_uri text NOT NULL,
    scope text NOT NULL,
    code_challenge text NOT NULL,
    code_challenge_method text NOT NULL,
    code_hash text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    used_at timestamptz
  );
  CREATE TABLE oauth_tokens (
    id text PRIMARY KEY,
    client_id text NOT NULL REFERENCES oauth_clients(id),
    code_id text NOT NULL REFERENCES oauth_codes(id),
    access_token_prefix text NOT NULL UNIQUE,
    access_token_hash text NOT NULL UNIQUE,
    scope text NOT NULL,
    token_type text NOT NULL,
    created_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL
  )`)
  await client.exec(oauthProviderMigrationSql())

  return db
}

export async function registerTestClient(db: TestDb) {
  return registerClient(db, {
    id: 'plugin-backend-core',
    name: 'Plugin Backend Core',
    redirectUris: ['https://plugin.example.com/oauth/callback'],
    scopes: ['plugin.read', 'plugin.write'],
    confidential: false,
  })
}

export async function getOAuthCodeRecord(db: TestDb, code: string) {
  const codeHash = await sha256(code)
  const [row] = await db.select().from(oauthCodes).where(eq(oauthCodes.codeHash, codeHash)).limit(1)
  return row
}

export async function getOAuthTokenRecord(db: TestDb, accessToken: string) {
  const secret = accessToken.split('.')[1]
  if (!secret) return null
  const accessTokenHash = await sha256(secret)
  const [row] = await db
    .select()
    .from(oauthTokens)
    .where(eq(oauthTokens.accessTokenHash, accessTokenHash))
    .limit(1)
  return row
}

export async function getOAuthClientRecord(db: TestDb, id: string) {
  const [row] = await db.select().from(oauthClients).where(eq(oauthClients.id, id)).limit(1)
  return row
}
