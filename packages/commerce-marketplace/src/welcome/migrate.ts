import { sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import type { WelcomeDbSchema } from './schema.js'
import { safely } from './errors.js'

/** Installs only welcome-owned records; prerequisite owners must apply their own explicit migrations. */
export async function pushWelcomeSchema<S extends WelcomeDbSchema>(q: Querier<S>): Promise<void> {
  await safely(async () => {
    await q.execute(sql`SELECT program_key, operation_id, target_path FROM referral_links LIMIT 0`)
    await q.execute(sql`SELECT id, visitor_hash FROM affiliate_program_click LIMIT 0`)
    await q.execute(sql`SELECT id, request_hash FROM affiliate_program_conversion LIMIT 0`)
    await q.execute(sql`SELECT id FROM ledger_account LIMIT 0`)
    await q.execute(sql`SELECT id, operation_id, sealed_at FROM promo LIMIT 0`)
    await q.execute(sql`SELECT promo_id, user_id FROM promo_recipient LIMIT 0`)
    await q.execute(sql`SELECT id FROM fraud_events LIMIT 0`)
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS affiliate_welcome_grant (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, program_key text NOT NULL,
      request_hash text NOT NULL, source_hash text NOT NULL, signup_event_id text NOT NULL, signup_at timestamptz(3) NOT NULL,
      anchor_receipt_id uuid, visitor_hash text, receipt_id uuid REFERENCES affiliate_program_click(id),
      link_id uuid REFERENCES referral_links(id), beneficiary_user_id uuid, referral_id uuid REFERENCES referrals(id),
      clicked_at timestamptz(3), receipt_expires_at timestamptz(3), ip_hash text,
      amount_minor bigint NOT NULL, currency text NOT NULL, policy jsonb NOT NULL,
      binding_state text NOT NULL, incentive_state text NOT NULL, reason text,
      promotion_id uuid, promotion_code text, promotion_sealed_at timestamptz(3),
      expires_at timestamptz(3) NOT NULL, created_at timestamptz(3) NOT NULL, updated_at timestamptz(3) NOT NULL,
      CONSTRAINT welcome_grant_identity_check CHECK (program_key ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$'
        AND signup_event_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'
        AND request_hash ~ '^[a-f0-9]{64}$' AND source_hash ~ '^[a-f0-9]{64}$'),
      CONSTRAINT welcome_grant_anchor_check CHECK ((anchor_receipt_id IS NULL OR visitor_hash IS NOT NULL)
        AND (visitor_hash IS NULL OR visitor_hash ~ '^[a-f0-9]{64}$')),
      CONSTRAINT welcome_grant_attribution_check CHECK (
        (receipt_id IS NULL AND link_id IS NULL AND beneficiary_user_id IS NULL AND clicked_at IS NULL
          AND receipt_expires_at IS NULL AND ip_hash IS NULL AND referral_id IS NULL)
        OR (receipt_id IS NOT NULL AND link_id IS NOT NULL AND beneficiary_user_id IS NOT NULL
          AND clicked_at IS NOT NULL AND receipt_expires_at IS NOT NULL AND ip_hash IS NOT NULL
          AND ip_hash ~ '^[a-f0-9]{16}$' AND receipt_expires_at > clicked_at AND clicked_at <= signup_at)),
      CONSTRAINT welcome_grant_state_check CHECK (
        (binding_state = 'accepted' AND incentive_state IN ('issued','expired') AND referral_id IS NOT NULL)
        OR (binding_state = 'held' AND incentive_state = 'pending' AND referral_id IS NOT NULL)
        OR (binding_state IN ('excluded','rejected') AND incentive_state = 'none')),
      CONSTRAINT welcome_grant_promotion_check CHECK (
        (incentive_state = 'issued' AND promotion_id IS NOT NULL AND promotion_code IS NOT NULL
          AND promotion_code ~ '^WELCOME_[A-F0-9]{36}$' AND promotion_sealed_at IS NOT NULL)
        OR (incentive_state <> 'issued' AND promotion_id IS NULL AND promotion_code IS NULL AND promotion_sealed_at IS NULL)),
      CONSTRAINT welcome_grant_money_check CHECK (amount_minor > 0 AND currency ~ '^[A-Z]{3}$' AND expires_at > signup_at),
      CONSTRAINT welcome_grant_policy_check CHECK (jsonb_typeof(policy) = 'object' AND NOT (policy ? 'amountMinor')
        AND policy->>'programKey' IS NOT NULL AND policy->>'currency' IS NOT NULL
        AND policy->>'programKey' = program_key AND policy->>'currency' = currency),
      CONSTRAINT welcome_grant_reason_check CHECK (reason IS NULL OR reason IN ('NO_ATTRIBUTION','SIGNUP_WINDOW_EXPIRED',
        'LATE_ATTRIBUTION','SELF_REFERRAL','REFERRAL_CONFLICT','FRAUD_HOLD','FRAUD_BLOCK','INCENTIVE_EXPIRED','REVIEW_REJECTED'))
    )`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS affiliate_welcome_grant_user_uq ON affiliate_welcome_grant(user_id)`))
    await q.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS affiliate_welcome_grant_referral_idx ON affiliate_welcome_grant(referral_id)`))
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS affiliate_welcome_review (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), grant_id uuid NOT NULL REFERENCES affiliate_welcome_grant(id),
      operation_id text NOT NULL, actor_user_id uuid NOT NULL, action text NOT NULL, reason text NOT NULL,
      result_binding_state text NOT NULL, result_incentive_state text NOT NULL, result_reason text, result_referral_id uuid,
      result_promotion_id uuid, result_promotion_code text, result_promotion_sealed_at timestamptz(3), reviewed_at timestamptz(3) NOT NULL,
      CONSTRAINT welcome_review_identity_check CHECK (operation_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'
        AND action IN ('retry','reject') AND length(reason) BETWEEN 1 AND 500 AND btrim(reason)=reason AND reason !~ '[[:cntrl:]]'),
      CONSTRAINT welcome_review_state_check CHECK (
        (result_binding_state = 'accepted' AND result_incentive_state IN ('issued','expired') AND result_referral_id IS NOT NULL)
        OR (result_binding_state = 'held' AND result_incentive_state = 'pending' AND result_referral_id IS NOT NULL)
        OR (result_binding_state = 'rejected' AND result_incentive_state = 'none' AND result_referral_id IS NOT NULL)),
      CONSTRAINT welcome_review_promotion_check CHECK (
        (result_incentive_state = 'issued' AND result_promotion_id IS NOT NULL AND result_promotion_code IS NOT NULL
          AND result_promotion_code ~ '^WELCOME_[A-F0-9]{36}$' AND result_promotion_sealed_at IS NOT NULL)
        OR (result_incentive_state <> 'issued' AND result_promotion_id IS NULL AND result_promotion_code IS NULL AND result_promotion_sealed_at IS NULL))
    )`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS affiliate_welcome_review_operation_uq ON affiliate_welcome_review(grant_id,operation_id)`))
  })
}
