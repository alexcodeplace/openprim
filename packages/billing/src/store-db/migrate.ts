import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import { sql } from 'drizzle-orm'
import type { BillingSchema } from './schema.js'

/** A table has the name of one of ours, and doesn't fit. Nothing was changed in it. */
export class BillingMigrateError extends Error {
  override readonly name = 'BillingMigrateError'
  readonly code = 'BILLING_MIGRATE' as const

  constructor(cause: unknown) {
    let reason = cause
    while (reason instanceof Error && reason.cause !== undefined) reason = reason.cause
    super(`webhook_events or charge_intents exists already and doesn't fit: ${reason instanceof Error ? reason.message : String(reason)}`, { cause })
  }
}

/**
 * Creates the two tables if they don't exist, and checks that older ones fit. With Drizzle Kit, export them from your schema file
 * instead.
 */
export async function pushSchema<S extends BillingSchema>(db: Querier<S>): Promise<void> {
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS webhook_events (
    event_id text PRIMARY KEY,
    claimed_at timestamptz,
    claim_token text,
    processed_at timestamptz
  )`))
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS charge_intents (
    charge_key text PRIMARY KEY,
    amount bigint NOT NULL,
    currency text NOT NULL,
    status text NOT NULL CONSTRAINT charge_intents_status_ck CHECK (status IN ('pending', 'settled', 'failed')),
    provider_ref text,
    claimed_at timestamptz NOT NULL,
    checked_at timestamptz
  )`))
  try {
    // One statement, so that a table that doesn't fit stays as it was. It saves what the stores save, and takes it back.
    await db.execute(sql`DO $$ BEGIN
      ALTER TABLE charge_intents ADD COLUMN IF NOT EXISTS provider_ref text, ADD COLUMN IF NOT EXISTS checked_at timestamptz;
      BEGIN
        INSERT INTO webhook_events (event_id, claimed_at, claim_token) VALUES ('openprim check', now(), '00000000-0000-4000-8000-000000000000')
          ON CONFLICT (event_id) DO UPDATE SET claimed_at = now(), claim_token = '00000000-0000-4000-8000-000000000000';
        UPDATE webhook_events SET claimed_at = NULL, processed_at = now() WHERE event_id = 'openprim check';
        INSERT INTO charge_intents (charge_key, amount, currency, status, claimed_at) VALUES ('openprim check', 1, 'EUR', 'pending', now())
          ON CONFLICT (charge_key) DO NOTHING;
        UPDATE charge_intents SET provider_ref = 'check', checked_at = now(), status = 'settled' WHERE charge_key = 'openprim check';
        UPDATE charge_intents SET status = 'failed' WHERE charge_key = 'openprim check';
        RAISE EXCEPTION 'take it back' USING ERRCODE = 'OP001';
      EXCEPTION WHEN SQLSTATE 'OP001' THEN NULL;
      END;
    END $$`)
  } catch (error) {
    throw new BillingMigrateError(error)
  }
  await db.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS charge_intents_open_idx ON charge_intents (claimed_at) WHERE status NOT IN ('settled', 'failed')`))
}
