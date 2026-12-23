// Schema mapped from maintained @better-auth/oauth-provider 1.7.4; no protocol code is copied.
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core'
import { baSession, betterAuthSchema, platformAccounts } from './engine-better-auth.internal.js'

export const oauthClient = pgTable('oauth_client', {
  id: text('id').primaryKey(),
  clientId: text('clientId').notNull().unique(),
  clientSecret: text('clientSecret'),
  clientDiscoveryId: text('clientDiscoveryId'),
  disabled: boolean('disabled').default(false),
  skipConsent: boolean('skipConsent'),
  enableEndSession: boolean('enableEndSession'),
  subjectType: text('subjectType'),
  scopes: text('scopes').array(),
  clientCredentialsScopes: text('clientCredentialsScopes').array().default([]),
  userId: text('userId').references(() => platformAccounts.id),
  createdAt: timestamp('createdAt', { withTimezone: true }),
  updatedAt: timestamp('updatedAt', { withTimezone: true }),
  name: text('name'),
  uri: text('uri'),
  icon: text('icon'),
  contacts: text('contacts').array(),
  tos: text('tos'),
  policy: text('policy'),
  softwareId: text('softwareId'),
  softwareVersion: text('softwareVersion'),
  softwareStatement: text('softwareStatement'),
  redirectUris: text('redirectUris').array().notNull(),
  postLogoutRedirectUris: text('postLogoutRedirectUris').array(),
  backchannelLogoutUri: text('backchannelLogoutUri'),
  backchannelLogoutSessionRequired: boolean('backchannelLogoutSessionRequired'),
  tokenEndpointAuthMethod: text('tokenEndpointAuthMethod'),
  applicationType: text('applicationType'),
  jwks: text('jwks'),
  jwksUri: text('jwksUri'),
  grantTypes: text('grantTypes').array(),
  responseTypes: text('responseTypes').array(),
  requirePKCE: boolean('requirePKCE'),
  dpopBoundAccessTokens: boolean('dpopBoundAccessTokens').default(false),
  referenceId: text('referenceId'),
  metadata: jsonb('metadata'),
}, table => [
  index('oauth_client_user_id_idx').on(table.userId),
])

export const oauthResource = pgTable('oauth_resource', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull().unique(),
  name: text('name').notNull(),
  accessTokenTtl: integer('accessTokenTtl'),
  refreshTokenTtl: integer('refreshTokenTtl'),
  signingAlgorithm: text('signingAlgorithm'),
  signingKeyId: text('signingKeyId'),
  allowedScopes: text('allowedScopes').array(),
  customClaims: jsonb('customClaims'),
  dpopBoundAccessTokensRequired: boolean('dpopBoundAccessTokensRequired').default(false),
  disabled: boolean('disabled').default(false),
  createdAt: timestamp('createdAt', { withTimezone: true }),
  updatedAt: timestamp('updatedAt', { withTimezone: true }),
  policyVersion: integer('policyVersion').default(1),
  metadata: jsonb('metadata'),
})

export const oauthClientResource = pgTable('oauth_client_resource', {
  id: text('id').primaryKey(),
  clientId: text('clientId').notNull().references(() => oauthClient.clientId, { onDelete: 'cascade' }),
  resourceId: text('resourceId').notNull().references(() => oauthResource.identifier, { onDelete: 'cascade' }),
  metadata: jsonb('metadata'),
  createdAt: timestamp('createdAt', { withTimezone: true }),
}, table => [
  index('oauth_client_resource_client_id_idx').on(table.clientId),
  index('oauth_client_resource_resource_id_idx').on(table.resourceId),
  uniqueIndex('oauth_client_resource_client_resource_uidx').on(table.clientId, table.resourceId),
])

export const oauthRefreshToken = pgTable('oauth_refresh_token', {
  id: text('id').primaryKey(),
  token: text('token').notNull().unique(),
  clientId: text('clientId').notNull().references(() => oauthClient.clientId, { onDelete: 'cascade' }),
  sessionId: text('sessionId').references(() => baSession.id, { onDelete: 'set null' }),
  userId: text('userId').notNull().references(() => platformAccounts.id, { onDelete: 'cascade' }),
  referenceId: text('referenceId'),
  authorizationCodeId: text('authorizationCodeId'),
  resources: text('resources').array(),
  requestedUserInfoClaims: text('requestedUserInfoClaims').array(),
  expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
  createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
  revoked: timestamp('revoked', { withTimezone: true }),
  rotatedAt: timestamp('rotatedAt', { withTimezone: true }),
  rotationReplayResponse: text('rotationReplayResponse'),
  rotationReplayExpiresAt: timestamp('rotationReplayExpiresAt', { withTimezone: true }),
  authTime: timestamp('authTime', { withTimezone: true }),
  confirmation: jsonb('confirmation'),
  scopes: text('scopes').array().notNull(),
}, table => [
  index('oauth_refresh_token_client_id_idx').on(table.clientId),
  index('oauth_refresh_token_session_id_idx').on(table.sessionId),
  index('oauth_refresh_token_user_id_idx').on(table.userId),
  index('oauth_refresh_token_authorization_code_id_idx').on(table.authorizationCodeId),
])

export const oauthAccessToken = pgTable('oauth_access_token', {
  id: text('id').primaryKey(),
  token: text('token').notNull().unique(),
  clientId: text('clientId').notNull().references(() => oauthClient.clientId, { onDelete: 'cascade' }),
  sessionId: text('sessionId').references(() => baSession.id, { onDelete: 'set null' }),
  userId: text('userId').references(() => platformAccounts.id, { onDelete: 'cascade' }),
  referenceId: text('referenceId'),
  authorizationCodeId: text('authorizationCodeId'),
  resources: text('resources').array(),
  requestedUserInfoClaims: text('requestedUserInfoClaims').array(),
  refreshId: text('refreshId').references(() => oauthRefreshToken.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
  createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
  revoked: timestamp('revoked', { withTimezone: true }),
  confirmation: jsonb('confirmation'),
  scopes: text('scopes').array().notNull(),
}, table => [
  index('oauth_access_token_client_id_idx').on(table.clientId),
  index('oauth_access_token_session_id_idx').on(table.sessionId),
  index('oauth_access_token_user_id_idx').on(table.userId),
  index('oauth_access_token_authorization_code_id_idx').on(table.authorizationCodeId),
  index('oauth_access_token_refresh_id_idx').on(table.refreshId),
])

export const oauthConsent = pgTable('oauth_consent', {
  id: text('id').primaryKey(),
  clientId: text('clientId').notNull().references(() => oauthClient.clientId, { onDelete: 'cascade' }),
  userId: text('userId').references(() => platformAccounts.id, { onDelete: 'cascade' }),
  referenceId: text('referenceId'),
  resources: text('resources').array(),
  requestedUserInfoClaims: text('requestedUserInfoClaims').array(),
  scopes: text('scopes').array().notNull(),
  createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull(),
}, table => [
  index('oauth_consent_client_id_idx').on(table.clientId),
  index('oauth_consent_user_id_idx').on(table.userId),
])

export const oauthClientAssertion = pgTable('oauth_client_assertion', {
  id: text('id').primaryKey(),
  expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
})

export const betterAuthOidcSchema = {
  ...betterAuthSchema,
  oauthClient,
  oauthResource,
  oauthClientResource,
  oauthRefreshToken,
  oauthAccessToken,
  oauthConsent,
  oauthClientAssertion,
}

/** Additive, idempotent statements. The host runs these through its migration workflow. */
export const betterAuthOidcMigrations: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS "oauth_client" (
  "id" text PRIMARY KEY,
  "clientId" text NOT NULL UNIQUE,
  "clientSecret" text,
  "clientDiscoveryId" text,
  "disabled" boolean DEFAULT false,
  "skipConsent" boolean,
  "enableEndSession" boolean,
  "subjectType" text,
  "scopes" text[],
  "clientCredentialsScopes" text[] DEFAULT '{}'::text[],
  "userId" text REFERENCES "platform_accounts"("id"),
  "createdAt" timestamptz,
  "updatedAt" timestamptz,
  "name" text,
  "uri" text,
  "icon" text,
  "contacts" text[],
  "tos" text,
  "policy" text,
  "softwareId" text,
  "softwareVersion" text,
  "softwareStatement" text,
  "redirectUris" text[] NOT NULL,
  "postLogoutRedirectUris" text[],
  "backchannelLogoutUri" text,
  "backchannelLogoutSessionRequired" boolean,
  "tokenEndpointAuthMethod" text,
  "applicationType" text,
  "jwks" text,
  "jwksUri" text,
  "grantTypes" text[],
  "responseTypes" text[],
  "requirePKCE" boolean,
  "dpopBoundAccessTokens" boolean DEFAULT false,
  "referenceId" text,
  "metadata" jsonb
)`,
  `CREATE INDEX IF NOT EXISTS "oauth_client_user_id_idx" ON "oauth_client" ("userId")`,
  `CREATE TABLE IF NOT EXISTS "oauth_resource" (
  "id" text PRIMARY KEY,
  "identifier" text NOT NULL UNIQUE,
  "name" text NOT NULL,
  "accessTokenTtl" integer,
  "refreshTokenTtl" integer,
  "signingAlgorithm" text,
  "signingKeyId" text,
  "allowedScopes" text[],
  "customClaims" jsonb,
  "dpopBoundAccessTokensRequired" boolean DEFAULT false,
  "disabled" boolean DEFAULT false,
  "createdAt" timestamptz,
  "updatedAt" timestamptz,
  "policyVersion" integer DEFAULT 1,
  "metadata" jsonb
)`,
  `CREATE TABLE IF NOT EXISTS "oauth_client_resource" (
  "id" text PRIMARY KEY,
  "clientId" text NOT NULL REFERENCES "oauth_client"("clientId") ON DELETE CASCADE,
  "resourceId" text NOT NULL REFERENCES "oauth_resource"("identifier") ON DELETE CASCADE,
  "metadata" jsonb,
  "createdAt" timestamptz
)`,
  `CREATE INDEX IF NOT EXISTS "oauth_client_resource_client_id_idx" ON "oauth_client_resource" ("clientId")`,
  `CREATE INDEX IF NOT EXISTS "oauth_client_resource_resource_id_idx" ON "oauth_client_resource" ("resourceId")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "oauth_client_resource_client_resource_uidx" ON "oauth_client_resource" ("clientId", "resourceId")`,
  `CREATE TABLE IF NOT EXISTS "oauth_refresh_token" (
  "id" text PRIMARY KEY,
  "token" text NOT NULL UNIQUE,
  "clientId" text NOT NULL REFERENCES "oauth_client"("clientId") ON DELETE CASCADE,
  "sessionId" text REFERENCES "session"("id") ON DELETE SET NULL,
  "userId" text NOT NULL REFERENCES "platform_accounts"("id") ON DELETE CASCADE,
  "referenceId" text,
  "authorizationCodeId" text,
  "resources" text[],
  "requestedUserInfoClaims" text[],
  "expiresAt" timestamptz NOT NULL,
  "createdAt" timestamptz NOT NULL,
  "revoked" timestamptz,
  "rotatedAt" timestamptz,
  "rotationReplayResponse" text,
  "rotationReplayExpiresAt" timestamptz,
  "authTime" timestamptz,
  "confirmation" jsonb,
  "scopes" text[] NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS "oauth_refresh_token_client_id_idx" ON "oauth_refresh_token" ("clientId")`,
  `CREATE INDEX IF NOT EXISTS "oauth_refresh_token_session_id_idx" ON "oauth_refresh_token" ("sessionId")`,
  `CREATE INDEX IF NOT EXISTS "oauth_refresh_token_user_id_idx" ON "oauth_refresh_token" ("userId")`,
  `CREATE INDEX IF NOT EXISTS "oauth_refresh_token_authorization_code_id_idx" ON "oauth_refresh_token" ("authorizationCodeId")`,
  `CREATE TABLE IF NOT EXISTS "oauth_access_token" (
  "id" text PRIMARY KEY,
  "token" text NOT NULL UNIQUE,
  "clientId" text NOT NULL REFERENCES "oauth_client"("clientId") ON DELETE CASCADE,
  "sessionId" text REFERENCES "session"("id") ON DELETE SET NULL,
  "userId" text REFERENCES "platform_accounts"("id") ON DELETE CASCADE,
  "referenceId" text,
  "authorizationCodeId" text,
  "resources" text[],
  "requestedUserInfoClaims" text[],
  "refreshId" text REFERENCES "oauth_refresh_token"("id") ON DELETE CASCADE,
  "expiresAt" timestamptz NOT NULL,
  "createdAt" timestamptz NOT NULL,
  "revoked" timestamptz,
  "confirmation" jsonb,
  "scopes" text[] NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS "oauth_access_token_client_id_idx" ON "oauth_access_token" ("clientId")`,
  `CREATE INDEX IF NOT EXISTS "oauth_access_token_session_id_idx" ON "oauth_access_token" ("sessionId")`,
  `CREATE INDEX IF NOT EXISTS "oauth_access_token_user_id_idx" ON "oauth_access_token" ("userId")`,
  `CREATE INDEX IF NOT EXISTS "oauth_access_token_authorization_code_id_idx" ON "oauth_access_token" ("authorizationCodeId")`,
  `CREATE INDEX IF NOT EXISTS "oauth_access_token_refresh_id_idx" ON "oauth_access_token" ("refreshId")`,
  `CREATE TABLE IF NOT EXISTS "oauth_consent" (
  "id" text PRIMARY KEY,
  "clientId" text NOT NULL REFERENCES "oauth_client"("clientId") ON DELETE CASCADE,
  "userId" text REFERENCES "platform_accounts"("id") ON DELETE CASCADE,
  "referenceId" text,
  "resources" text[],
  "requestedUserInfoClaims" text[],
  "scopes" text[] NOT NULL,
  "createdAt" timestamptz NOT NULL,
  "updatedAt" timestamptz NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS "oauth_consent_client_id_idx" ON "oauth_consent" ("clientId")`,
  `CREATE INDEX IF NOT EXISTS "oauth_consent_user_id_idx" ON "oauth_consent" ("userId")`,
  `CREATE TABLE IF NOT EXISTS "oauth_client_assertion" (
  "id" text PRIMARY KEY,
  "expiresAt" timestamptz NOT NULL
)`,
  // Tables made by earlier versions have plain references, which keep a client or user from being deleted.
  ...([
    ['oauth_refresh_token', 'clientId', 'oauth_client', 'clientId'],
    ['oauth_refresh_token', 'userId', 'platform_accounts', 'id'],
    ['oauth_access_token', 'clientId', 'oauth_client', 'clientId'],
    ['oauth_access_token', 'userId', 'platform_accounts', 'id'],
    ['oauth_access_token', 'refreshId', 'oauth_refresh_token', 'id'],
    ['oauth_consent', 'clientId', 'oauth_client', 'clientId'],
    ['oauth_consent', 'userId', 'platform_accounts', 'id'],
  ] as const).flatMap(([table, column, target, key]) => [
    // Drizzle Kit gives them other names.
    `DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND c.conkey = ARRAY[a.attnum]
    WHERE c.conrelid = '"${table}"'::regclass AND c.confrelid = '"${target}"'::regclass AND a.attname = '${column}'
      AND c.contype = 'f' AND c.confdeltype = 'c'
  ) THEN
    ALTER TABLE "${table}"
      DROP CONSTRAINT IF EXISTS "${table}_${column}_fkey",
      ADD CONSTRAINT "${table}_${column}_fkey" FOREIGN KEY ("${column}") REFERENCES "${target}"("${key}") ON DELETE CASCADE NOT VALID;
  END IF;
END $$`,
    // Separate, because checking the existing rows does not hold up sign-ins this way.
    `DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = '"${table}"'::regclass AND conname = '${table}_${column}_fkey' AND NOT convalidated
  ) THEN
    ALTER TABLE "${table}" VALIDATE CONSTRAINT "${table}_${column}_fkey";
  END IF;
END $$`,
  ]),
]
