import { sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import type { AccountsDbSchema } from './schema.js'
import { AccountError } from './errors.js'

const statements = [
  sql`CREATE TABLE IF NOT EXISTS ledger_entries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), delta bigint NOT NULL, currency text,
    reason text NOT NULL, ref jsonb, idempotency_key text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  sql`CREATE UNIQUE INDEX IF NOT EXISTS ledger_entries_idempotency_key_uq ON ledger_entries(idempotency_key)`,
  sql`CREATE TABLE IF NOT EXISTS wallet_balances (
    owner_id text PRIMARY KEY, balance bigint NOT NULL DEFAULT 0, updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  sql`CREATE TABLE IF NOT EXISTS ledger_entry_vesting (
    entry_id uuid PRIMARY KEY, mature_at timestamptz, swept_at timestamptz, withdrawable_at timestamptz
  )`,
  sql`CREATE INDEX IF NOT EXISTS ledger_entry_vesting_mature_idx ON ledger_entry_vesting(mature_at) WHERE swept_at IS NULL`,
  sql`CREATE TABLE IF NOT EXISTS wallet_vesting (
    owner_id text PRIMARY KEY,
    pending_minor bigint NOT NULL DEFAULT 0,
    matured_minor bigint NOT NULL DEFAULT 0,
    carried_debt_minor bigint NOT NULL DEFAULT 0,
    withdrawable_minor bigint NOT NULL DEFAULT 0,
    lifetime_earned_minor bigint NOT NULL DEFAULT 0,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT wallet_vesting_pending_minor_nonneg CHECK (pending_minor >= 0),
    CONSTRAINT wallet_vesting_matured_minor_nonneg CHECK (matured_minor >= 0),
    CONSTRAINT wallet_vesting_carried_debt_minor_nonneg CHECK (carried_debt_minor >= 0),
    CONSTRAINT wallet_vesting_withdrawable_minor_nonneg CHECK (withdrawable_minor >= 0)
  )`,
  sql`CREATE TABLE IF NOT EXISTS ledger_account (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_ref text NOT NULL,
    purpose text NOT NULL, currency text NOT NULL, kind text NOT NULL,
    status text NOT NULL DEFAULT 'active', wallet_owner_id text NOT NULL,
    created_at timestamptz(3) NOT NULL DEFAULT now(),
    CONSTRAINT ledger_account_kind_ck CHECK (kind IN ('cash','credit')),
    CONSTRAINT ledger_account_status_ck CHECK (status IN ('active','frozen')),
    CONSTRAINT ledger_account_currency_ck CHECK (currency ~ '^[A-Z]{3}$')
  )`,
  sql`CREATE UNIQUE INDEX IF NOT EXISTS ledger_account_owner_purpose_currency_uq ON ledger_account(owner_ref,purpose,currency)`,
  sql`CREATE UNIQUE INDEX IF NOT EXISTS ledger_account_wallet_uq ON ledger_account(wallet_owner_id)`,
  sql`CREATE TABLE IF NOT EXISTS ledger_account_credit (
    id uuid PRIMARY KEY REFERENCES ledger_entries(id), account_id uuid NOT NULL REFERENCES ledger_account(id),
    operation_id text NOT NULL, amount_minor bigint NOT NULL, reversed_minor bigint NOT NULL DEFAULT 0,
    source_type text NOT NULL, source_id text NOT NULL, mature_at timestamptz(3) NOT NULL,
    original_withdrawable_at timestamptz(3),
    CONSTRAINT ledger_account_credit_amount_ck CHECK (amount_minor > 0 AND reversed_minor >= 0 AND reversed_minor <= amount_minor)
  )`,
  sql`CREATE UNIQUE INDEX IF NOT EXISTS ledger_account_credit_operation_uq ON ledger_account_credit(account_id,operation_id)`,
  sql`CREATE UNIQUE INDEX IF NOT EXISTS ledger_account_credit_identity_uq ON ledger_account_credit(id,account_id)`,
  sql`CREATE INDEX IF NOT EXISTS ledger_account_credit_source_idx ON ledger_account_credit(account_id,source_type,source_id)`,
  sql`CREATE TABLE IF NOT EXISTS ledger_account_reversal (
    id uuid PRIMARY KEY REFERENCES ledger_entries(id), account_id uuid NOT NULL, credit_id uuid NOT NULL,
    operation_id text NOT NULL, amount_minor bigint NOT NULL,
    CONSTRAINT ledger_account_reversal_source_fk FOREIGN KEY (credit_id,account_id) REFERENCES ledger_account_credit(id,account_id),
    CONSTRAINT ledger_account_reversal_amount_ck CHECK (amount_minor > 0)
  )`,
  sql`CREATE UNIQUE INDEX IF NOT EXISTS ledger_account_reversal_operation_uq ON ledger_account_reversal(account_id,operation_id)`,
  sql`CREATE TABLE IF NOT EXISTS ledger_account_reservation (
    id uuid PRIMARY KEY REFERENCES ledger_entries(id), account_id uuid NOT NULL REFERENCES ledger_account(id),
    operation_id text NOT NULL, amount_minor bigint NOT NULL, restored_minor bigint NOT NULL DEFAULT 0,
    use text NOT NULL, state text NOT NULL DEFAULT 'reserved',
    CONSTRAINT ledger_account_reservation_use_ck CHECK (use IN ('purchase','payout')),
    CONSTRAINT ledger_account_reservation_amount_ck CHECK (amount_minor > 0 AND restored_minor >= 0 AND restored_minor <= amount_minor),
    CONSTRAINT ledger_account_reservation_state_ck CHECK (state IN ('reserved','consumed','released') AND ((state = 'released') = (restored_minor = amount_minor)))
  )`,
  sql`CREATE UNIQUE INDEX IF NOT EXISTS ledger_account_reservation_operation_uq ON ledger_account_reservation(account_id,operation_id)`,
  sql`CREATE UNIQUE INDEX IF NOT EXISTS ledger_account_reservation_identity_uq ON ledger_account_reservation(id,account_id)`,
  sql`CREATE TABLE IF NOT EXISTS ledger_account_restoration (
    id uuid PRIMARY KEY REFERENCES ledger_entries(id), account_id uuid NOT NULL, reservation_id uuid NOT NULL,
    operation_id text NOT NULL, amount_minor bigint NOT NULL,
    CONSTRAINT ledger_account_restoration_source_fk FOREIGN KEY (reservation_id,account_id) REFERENCES ledger_account_reservation(id,account_id),
    CONSTRAINT ledger_account_restoration_amount_ck CHECK (amount_minor > 0)
  )`,
  sql`CREATE UNIQUE INDEX IF NOT EXISTS ledger_account_restoration_operation_uq ON ledger_account_restoration(account_id,operation_id)`,
  sql`CREATE TABLE IF NOT EXISTS ledger_account_authorization (
    account_id uuid NOT NULL, credit_id uuid NOT NULL, operation_id text NOT NULL, withdrawable_at timestamptz(3) NOT NULL,
    PRIMARY KEY (account_id,operation_id),
    CONSTRAINT ledger_account_authorization_source_fk FOREIGN KEY (credit_id,account_id) REFERENCES ledger_account_credit(id,account_id)
  )`,
]

/** Explicit, idempotent setup. Existing journal and legacy wallet values are never reclassified. */
export async function pushAccountsSchema<S extends AccountsDbSchema>(db: Querier<S>): Promise<void> {
  for (let i = 0; i < statements.length; i++) {
    try { await db.execute(createInTurn(statements[i]!)) }
    catch { throw new AccountError('ACCOUNT_MIGRATION_FAILED', `statement_${i + 1}`) }
  }
}
