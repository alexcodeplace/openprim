import type { Querier, Schema } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import { sql } from 'drizzle-orm'

/** Creates the two tables if they don't exist. With Drizzle Kit, export them from your schema file instead. */
export async function pushSchema<S extends Schema>(db: Querier<S>): Promise<void> {
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS billing_subscriptions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner text NOT NULL,
    provider text NOT NULL,
    start_ref text,
    provider_ref text,
    customer_ref text,
    plan text NOT NULL,
    price_ref text NOT NULL,
    seats integer NOT NULL CONSTRAINT billing_subscriptions_seats_ck CHECK (seats > 0),
    next_plan text,
    next_seats integer,
    status text NOT NULL,
    paid_until timestamptz,
    active_until timestamptz,
    ends_at timestamptz,
    cut_at timestamptz,
    end_wanted text,
    paid_ref text,
    refunds jsonb NOT NULL DEFAULT '{}'::jsonb,
    unknown_price text,
    asked integer NOT NULL DEFAULT 0,
    answered integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    adopted_at timestamptz,
    agreed_at timestamptz,
    closed_at timestamptz,
    checked_at timestamptz
  )`))
  await db.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS billing_subscriptions_provider_ref_idx ON billing_subscriptions (provider, provider_ref)`))
  await db.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS billing_subscriptions_owner_idx ON billing_subscriptions (owner)`))
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS billing_subscription_owners (
    owner text PRIMARY KEY,
    reported text,
    active_until timestamptz
  )`))
  await db.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS billing_subscription_owners_active_until_idx ON billing_subscription_owners (active_until)`))
}
