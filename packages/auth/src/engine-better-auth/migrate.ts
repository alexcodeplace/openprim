import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import { sql } from 'drizzle-orm'
import type { betterAuthSchema } from '../engine-better-auth.internal.js'

/** Creates the five tables if they don't exist. With Drizzle Kit, export them from your schema file instead. */
export async function pushSchema<S extends typeof betterAuthSchema>(db: Querier<S>): Promise<void> {
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS platform_accounts (
    id text PRIMARY KEY,
    email varchar(255) NOT NULL UNIQUE,
    name varchar(255),
    "emailVerified" boolean DEFAULT false,
    avatar_url text,
    created_at timestamptz,
    updated_at timestamptz
  )`))
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS session (
    id text PRIMARY KEY,
    token text NOT NULL UNIQUE,
    "userId" text NOT NULL,
    "expiresAt" timestamptz NOT NULL,
    "createdAt" timestamptz NOT NULL,
    "updatedAt" timestamptz NOT NULL,
    "ipAddress" text,
    "userAgent" text
  )`))
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS account (
    id text PRIMARY KEY,
    "userId" text NOT NULL,
    "accountId" text NOT NULL,
    "providerId" text NOT NULL,
    "accessToken" text,
    "refreshToken" text,
    "idToken" text,
    "expiresAt" timestamptz,
    password text,
    "createdAt" timestamptz NOT NULL,
    "updatedAt" timestamptz NOT NULL,
    "accessTokenExpiresAt" timestamptz,
    "refreshTokenExpiresAt" timestamptz,
    scope text
  )`))
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS verification (
    id text PRIMARY KEY,
    identifier text NOT NULL,
    value text NOT NULL,
    "expiresAt" timestamptz NOT NULL,
    "createdAt" timestamptz,
    "updatedAt" timestamptz
  )`))
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS jwks (
    id text PRIMARY KEY,
    "publicKey" text NOT NULL,
    "privateKey" text NOT NULL,
    "createdAt" timestamptz NOT NULL,
    "expiresAt" timestamptz,
    alg text,
    crv text
  )`))
}
