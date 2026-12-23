import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import { sql } from 'drizzle-orm'
import type { VestingSchema } from './vesting-schema.js'

/** Creates the two tables if they don't exist. With Drizzle Kit, export them from your schema file instead. */
export async function pushSchema<S extends VestingSchema>(db: Querier<S>): Promise<void> {
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS ledger_entry_vesting (
    entry_id uuid PRIMARY KEY,
    mature_at timestamptz,
    swept_at timestamptz,
    withdrawable_at timestamptz
  )`))
  await db.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS ledger_entry_vesting_mature_idx ON ledger_entry_vesting (mature_at) WHERE swept_at IS NULL`))
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS wallet_vesting (
    owner_id text PRIMARY KEY,
    pending_minor bigint NOT NULL DEFAULT 0 CONSTRAINT wallet_vesting_pending_minor_nonneg CHECK (pending_minor >= 0),
    matured_minor bigint NOT NULL DEFAULT 0 CONSTRAINT wallet_vesting_matured_minor_nonneg CHECK (matured_minor >= 0),
    carried_debt_minor bigint NOT NULL DEFAULT 0 CONSTRAINT wallet_vesting_carried_debt_minor_nonneg CHECK (carried_debt_minor >= 0),
    withdrawable_minor bigint NOT NULL DEFAULT 0 CONSTRAINT wallet_vesting_withdrawable_minor_nonneg CHECK (withdrawable_minor >= 0),
    lifetime_earned_minor bigint NOT NULL DEFAULT 0,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`))
}
