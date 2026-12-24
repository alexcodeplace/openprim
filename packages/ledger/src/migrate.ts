import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import { sql } from 'drizzle-orm'
import type { LedgerSchema } from './schema.js'

/** Creates the two tables if they don't exist. With Drizzle Kit, export them from your schema file instead. */
export async function pushSchema<S extends LedgerSchema>(db: Querier<S>): Promise<void> {
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS ledger_entries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    delta bigint NOT NULL,
    currency text,
    reason text NOT NULL,
    ref jsonb,
    idempotency_key text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`))
  await db.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS ledger_entries_idempotency_key_uq ON ledger_entries (idempotency_key)`))
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS wallet_balances (
    owner_id text PRIMARY KEY,
    balance bigint NOT NULL DEFAULT 0,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`))
}
