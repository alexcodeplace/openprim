import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import { sql } from 'drizzle-orm'
import type { AffiliateSchema } from './schema.js'

const types = () => [
  sql`CREATE TYPE referral_kind AS ENUM ('referral', 'affiliate')`,
  sql`CREATE TYPE referral_status AS ENUM ('pending', 'qualified', 'rejected', 'quarantined')`,
  sql`CREATE TYPE affiliate_entry_type AS ENUM ('affiliate_commission', 'referral_reward', 'refund_clawback', 'adjustment', 'redemption')`,
  sql`CREATE TYPE affiliate_enrollment_status AS ENUM ('active', 'suspended', 'revoked')`,
  sql`CREATE TYPE affiliate_stripe_status AS ENUM ('none', 'pending', 'restricted', 'enabled', 'rejected')`,
  sql`CREATE TYPE affiliate_payout_status AS ENUM ('requested', 'approved', 'processing', 'paid', 'failed', 'cancelled')`,
]

const tables = () => [
  sql`CREATE TABLE IF NOT EXISTS referral_links (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_user_id uuid NOT NULL,
    code text NOT NULL CONSTRAINT referral_links_code_unique UNIQUE,
    kind referral_kind NOT NULL DEFAULT 'referral',
    commission_pct_override integer,
    commission_window_days_override integer,
    program_key text,
    operation_id text,
    target_path text,
    active boolean NOT NULL DEFAULT true,
    disabled_by_admin_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT referral_links_program_metadata_check CHECK (
      (program_key IS NULL AND operation_id IS NULL AND target_path IS NULL)
      OR (program_key IS NOT NULL AND operation_id IS NOT NULL AND target_path IS NOT NULL
        AND program_key ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$'
        AND operation_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$'
        AND length(target_path) BETWEEN 1 AND 2048
        AND left(target_path, 1) = '/' AND left(target_path, 2) <> '//'
        AND target_path !~ '[[:cntrl:]]' AND position(chr(92) in target_path) = 0
        AND code ~ '^[A-F0-9]{32}$')
    )
  )`,
  sql`ALTER TABLE referral_links ADD COLUMN IF NOT EXISTS disabled_by_admin_at timestamptz`,
  sql`CREATE INDEX IF NOT EXISTS referral_links_owner_idx ON referral_links (owner_user_id)`,
  sql`CREATE UNIQUE INDEX IF NOT EXISTS referral_links_program_operation_uq ON referral_links (owner_user_id, operation_id)`,
  sql`CREATE INDEX IF NOT EXISTS referral_links_program_owner_idx ON referral_links (owner_user_id, program_key, created_at, id)`,

  sql`CREATE TABLE IF NOT EXISTS referrals (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    referrer_user_id uuid NOT NULL,
    referee_user_id uuid NOT NULL CONSTRAINT referrals_referee_user_id_unique UNIQUE,
    link_id uuid NOT NULL CONSTRAINT referrals_link_id_referral_links_id_fk REFERENCES referral_links (id),
    kind referral_kind NOT NULL,
    status referral_status NOT NULL DEFAULT 'pending',
    qualified_at timestamptz,
    clicked_at timestamptz,
    commission_pct integer,
    commission_window_ends_at timestamptz,
    commission_orders_remaining integer,
    referee_promo_code_id uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    visitor_id_referrer text,
    visitor_id_referee text,
    ip_hash_referee text,
    quarantined_at timestamptz
  )`,
  sql`CREATE INDEX IF NOT EXISTS referrals_referrer_idx ON referrals (referrer_user_id)`,
  sql`CREATE INDEX IF NOT EXISTS referrals_referrer_status_idx ON referrals (referrer_user_id, status)`,

  sql`CREATE TABLE IF NOT EXISTS affiliate_entries (
    entry_id uuid PRIMARY KEY,
    owner_id text NOT NULL,
    entry_type affiliate_entry_type NOT NULL,
    source_type text NOT NULL,
    source_id text NOT NULL,
    referral_id uuid CONSTRAINT affiliate_entries_referral_id_referrals_id_fk REFERENCES referrals (id),
    resolved_pct smallint,
    memo text,
    consumed_at timestamptz
  )`,
  sql`CREATE UNIQUE INDEX IF NOT EXISTS affiliate_entries_idem_uq ON affiliate_entries (entry_type, source_type, source_id)`,
  sql`CREATE INDEX IF NOT EXISTS affiliate_entries_source_idx ON affiliate_entries (source_type, source_id)`,
  sql`CREATE INDEX IF NOT EXISTS affiliate_entries_unconsumed_idx ON affiliate_entries (source_type, source_id) WHERE consumed_at IS NULL`,

  sql`CREATE TABLE IF NOT EXISTS affiliate_enrollments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL CONSTRAINT affiliate_enrollments_user_id_unique UNIQUE,
    status affiliate_enrollment_status NOT NULL,
    commission_pct integer,
    enrolled_at timestamptz NOT NULL DEFAULT now(),
    suspended_at timestamptz,
    suspended_reason text,
    stripe_account_id text CONSTRAINT affiliate_enrollments_stripe_account_id_unique UNIQUE,
    stripe_status affiliate_stripe_status NOT NULL DEFAULT 'none',
    stripe_payouts_enabled boolean NOT NULL DEFAULT false,
    stripe_updated_at timestamptz,
    tos_accepted_at timestamptz NOT NULL,
    tos_version text NOT NULL
  )`,
  sql`CREATE INDEX IF NOT EXISTS affiliate_enrollments_status_idx ON affiliate_enrollments (status)`,
  sql`CREATE INDEX IF NOT EXISTS affiliate_enrollments_stripe_acct_idx ON affiliate_enrollments (stripe_account_id) WHERE stripe_account_id IS NOT NULL`,

  sql`CREATE TABLE IF NOT EXISTS affiliate_payouts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid,
    enrollment_id uuid CONSTRAINT affiliate_payouts_enrollment_id_affiliate_enrollments_id_fk REFERENCES affiliate_enrollments (id),
    funding_account_id uuid,
    funding_owner_ref text,
    amount_agorot bigint NOT NULL,
    status affiliate_payout_status NOT NULL,
    requested_at timestamptz NOT NULL DEFAULT now(),
    approved_at timestamptz,
    approved_by_user_id uuid,
    processing_at timestamptz,
    paid_at timestamptz,
    failed_at timestamptz,
    failure_reason text,
    stripe_transfer_id text CONSTRAINT affiliate_payouts_stripe_transfer_id_unique UNIQUE,
    stripe_payout_id text CONSTRAINT affiliate_payouts_stripe_payout_id_unique UNIQUE,
    idempotency_key text NOT NULL CONSTRAINT affiliate_payouts_idempotency_key_unique UNIQUE,
    ledger_entry_id uuid CONSTRAINT affiliate_payouts_ledger_entry_id_unique UNIQUE,
    CONSTRAINT affiliate_payouts_funding_check CHECK (
      (user_id IS NOT NULL AND enrollment_id IS NOT NULL AND funding_account_id IS NULL AND funding_owner_ref IS NULL)
      OR (user_id IS NULL AND enrollment_id IS NULL AND funding_account_id IS NOT NULL AND funding_owner_ref IS NOT NULL)
    )
  )`,
  sql`CREATE INDEX IF NOT EXISTS affiliate_payouts_user_idx ON affiliate_payouts (user_id, requested_at)`,
  sql`CREATE INDEX IF NOT EXISTS affiliate_payouts_status_idx ON affiliate_payouts (status)`,
  sql`CREATE UNIQUE INDEX IF NOT EXISTS affiliate_payouts_one_active_idx ON affiliate_payouts (user_id)
    WHERE status IN ('requested', 'approved', 'processing')`,
  sql`CREATE UNIQUE INDEX IF NOT EXISTS affiliate_payouts_one_active_account_idx ON affiliate_payouts (funding_account_id)
    WHERE status IN ('requested', 'approved', 'processing')`,

  sql`CREATE TABLE IF NOT EXISTS affiliate_payout_transfers (
    payout_id uuid PRIMARY KEY CONSTRAINT affiliate_payout_transfers_payout_id_affiliate_payouts_id_fk REFERENCES affiliate_payouts (id),
    provider text NOT NULL,
    currency text NOT NULL,
    recipient_kind text NOT NULL,
    recipient_id text NOT NULL,
    state text NOT NULL DEFAULT 'ready',
    provider_ref text,
    approval_mode text,
    approved_by text,
    approved_at timestamptz,
    attempted_at timestamptz,
    checked_at timestamptz,
    error_code text,
    CONSTRAINT affiliate_payout_transfers_state_check
      CHECK (state IN ('ready','submitting','submitted','pending','unknown','paid','failed','cancelled')),
    CONSTRAINT affiliate_payout_transfers_recipient_check CHECK (recipient_kind IN ('email','account')),
    CONSTRAINT affiliate_payout_transfers_approval_check
      CHECK (approval_mode IS NULL OR approval_mode = 'automatic' OR (approval_mode = 'manual' AND approved_by IS NOT NULL))
  )`,
  sql`CREATE UNIQUE INDEX IF NOT EXISTS affiliate_payout_transfers_provider_ref_uq ON affiliate_payout_transfers (provider, provider_ref)`,
  sql`CREATE INDEX IF NOT EXISTS affiliate_payout_transfers_state_idx ON affiliate_payout_transfers (state)`,

  sql`CREATE TABLE IF NOT EXISTS fraud_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    referral_id uuid CONSTRAINT fraud_events_referral_id_referrals_id_fk REFERENCES referrals (id),
    decision_point text NOT NULL,
    adapter text NOT NULL,
    action text NOT NULL,
    codes text[] NOT NULL DEFAULT '{}'::text[],
    detail jsonb,
    resolved_by uuid,
    resolved_at timestamptz,
    ts timestamptz NOT NULL DEFAULT now()
  )`,
  sql`CREATE INDEX IF NOT EXISTS fraud_events_user_ts_idx ON fraud_events (user_id, ts DESC NULLS LAST)`,
  sql`CREATE INDEX IF NOT EXISTS fraud_events_resolved_ts_idx ON fraud_events (resolved_at, ts DESC NULLS LAST)`,
  sql`CREATE INDEX IF NOT EXISTS fraud_events_referral_idx ON fraud_events (referral_id) WHERE referral_id IS NOT NULL`,
  sql`CREATE UNIQUE INDEX IF NOT EXISTS fraud_events_open_uq ON fraud_events (user_id, referral_id, decision_point, adapter)
    WHERE referral_id IS NOT NULL AND resolved_at IS NULL`,
  sql`CREATE UNIQUE INDEX IF NOT EXISTS fraud_events_open_noref_uq ON fraud_events (user_id, decision_point, adapter)
    WHERE referral_id IS NULL AND resolved_at IS NULL`,
]

/** Creates the seven tables if they don't exist. With Drizzle Kit, export them and their enums from your schema file instead. */
export async function pushSchema<S extends AffiliateSchema>(db: Querier<S>): Promise<void> {
  // Postgres has no CREATE TYPE IF NOT EXISTS.
  for (const type of types()) await db.execute(createInTurn(sql`BEGIN ${type}; EXCEPTION WHEN duplicate_object THEN NULL; END`))
  for (const table of tables()) await db.execute(createInTurn(table))
}
