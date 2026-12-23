import type { Querier } from '@openprim/db'
import { sql } from 'drizzle-orm'
import type { BillingSchema } from './schema.js'

/** Creates the two tables if they don't exist. With Drizzle Kit, export them from your schema file instead. */
export async function pushSchema<S extends BillingSchema>(db: Querier<S>): Promise<void> {
  await db.execute(sql`CREATE TABLE IF NOT EXISTS webhook_events (
    event_id text PRIMARY KEY,
    claimed_at timestamptz,
    claim_token text,
    processed_at timestamptz
  )`)
  await db.execute(sql`CREATE TABLE IF NOT EXISTS charge_intents (
    charge_key text PRIMARY KEY,
    amount bigint NOT NULL,
    currency text NOT NULL,
    status text NOT NULL CONSTRAINT charge_intents_status_ck CHECK (status IN ('pending', 'settled')),
    provider_ref text,
    claimed_at timestamptz NOT NULL
  )`)
  await db.execute(sql`CREATE INDEX IF NOT EXISTS charge_intents_open_idx ON charge_intents (claimed_at) WHERE status = 'pending'`)
}
