import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import { sql } from 'drizzle-orm'
import type { EntitlementsSchema } from './schema.js'

/** Creates the two tables if they don't exist. With Drizzle Kit, export them from your schema file instead. */
export async function pushSchema<S extends EntitlementsSchema>(db: Querier<S>): Promise<void> {
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS entitlements (
    account text NOT NULL,
    capability text NOT NULL,
    tier text NOT NULL,
    granted_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz,
    CONSTRAINT entitlements_account_capability_pk PRIMARY KEY (account, capability)
  )`))
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS entitlement_tier_grants (
    capability text NOT NULL,
    tier text NOT NULL,
    quota_key text NOT NULL DEFAULT '',
    quota_value integer,
    CONSTRAINT entitlement_tier_grants_capability_tier_quota_pk PRIMARY KEY (capability, tier, quota_key)
  )`))
}
