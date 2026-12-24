import { sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import type { ProgramsDbSchema } from '../programs/schema.js'
import { safely } from './errors.js'

/** Add only conversion-owned records; existing programs/accounts must already be installed. */
export async function pushProgramConversionsSchema<S extends ProgramsDbSchema>(q: Querier<S>): Promise<void> {
  await safely(async () => {
    await q.execute(sql`SELECT program_key, operation_id, target_path FROM referral_links LIMIT 0`)
    await q.execute(sql`SELECT id FROM affiliate_program_click LIMIT 0`)
    await q.execute(sql`SELECT id FROM ledger_account LIMIT 0`)
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS affiliate_program_conversion (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), checkout_id text NOT NULL, buyer_user_id uuid NOT NULL,
      program_key text NOT NULL, kind text NOT NULL, currency text NOT NULL, policy jsonb NOT NULL,
      request_hash text NOT NULL, source_hash text NOT NULL, visitor_hash text NOT NULL,
      receipt_id uuid, link_id uuid, beneficiary_user_id uuid, ip_hash text,
      attributed_at timestamptz(3), receipt_expires_at timestamptz(3),
      nominal_minor bigint NOT NULL, credited_minor bigint NOT NULL DEFAULT 0, reversed_minor bigint NOT NULL DEFAULT 0,
      pre_credit_reversed_minor bigint NOT NULL DEFAULT 0, refund_target_minor bigint NOT NULL DEFAULT 0,
      qualification_claimed boolean NOT NULL DEFAULT false,
      paid_at timestamptz(3), payment_ref text, confirmed_at timestamptz(3), confirmation_ref text,
      account_id uuid, credit_id uuid, mature_at timestamptz(3), withdrawable_at timestamptz(3),
      state text NOT NULL, reason text, signal_codes text[] NOT NULL DEFAULT '{}',
      created_at timestamptz(3) NOT NULL, updated_at timestamptz(3) NOT NULL,
      CONSTRAINT program_conversion_identity_check CHECK (
        checkout_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' AND program_key ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$'
        AND currency ~ '^[A-Z]{3}$' AND kind IN ('affiliate','referral')),
      CONSTRAINT program_conversion_hash_check CHECK (
        request_hash ~ '^[a-f0-9]{64}$' AND source_hash ~ '^[a-f0-9]{64}$' AND visitor_hash ~ '^[a-f0-9]{64}$'),
      CONSTRAINT program_conversion_attribution_check CHECK (
        (receipt_id IS NULL AND link_id IS NULL AND beneficiary_user_id IS NULL AND ip_hash IS NULL AND attributed_at IS NULL AND receipt_expires_at IS NULL)
        OR (receipt_id IS NOT NULL AND link_id IS NOT NULL AND beneficiary_user_id IS NOT NULL AND ip_hash IS NOT NULL
          AND ip_hash ~ '^[a-f0-9]{16}$' AND attributed_at IS NOT NULL AND receipt_expires_at IS NOT NULL AND receipt_expires_at > attributed_at)),
      CONSTRAINT program_conversion_amount_check CHECK (
        nominal_minor >= 0 AND credited_minor >= 0 AND reversed_minor BETWEEN 0 AND credited_minor
        AND pre_credit_reversed_minor >= 0 AND pre_credit_reversed_minor <= nominal_minor
        AND credited_minor <= nominal_minor - pre_credit_reversed_minor AND refund_target_minor BETWEEN 0 AND nominal_minor),
      CONSTRAINT program_conversion_credit_check CHECK (
        (credit_id IS NULL AND account_id IS NULL AND mature_at IS NULL AND withdrawable_at IS NULL AND credited_minor = 0)
        OR (credit_id IS NOT NULL AND account_id IS NOT NULL AND mature_at IS NOT NULL AND credited_minor > 0 AND qualification_claimed)),
      CONSTRAINT program_conversion_proof_check CHECK (
        ((paid_at IS NULL) = (payment_ref IS NULL)) AND ((confirmed_at IS NULL) = (confirmation_ref IS NULL))
        AND (confirmed_at IS NULL OR (paid_at IS NOT NULL AND confirmed_at >= paid_at))),
      CONSTRAINT program_conversion_state_check CHECK (state IN ('frozen','waiting','held','credited','reversed','excluded','cancelled')),
      CONSTRAINT program_conversion_policy_check CHECK (
        jsonb_typeof(policy) = 'object' AND policy->>'programKey' IS NOT NULL AND policy->>'kind' IS NOT NULL AND policy->>'currency' IS NOT NULL
        AND policy->>'programKey' = program_key AND policy->>'kind' = kind AND policy->>'currency' = currency),
      CONSTRAINT program_conversion_codes_check CHECK (
        cardinality(signal_codes) <= 64 AND array_position(signal_codes, NULL) IS NULL AND length(array_to_string(signal_codes, '')) <= 6400 AND array_to_string(signal_codes, '') !~ '[^A-Za-z0-9_:-]')
    )`))
    await q.execute(sql`ALTER TABLE affiliate_program_conversion ADD COLUMN IF NOT EXISTS signup_grant_id uuid`)
    await q.execute(sql`ALTER TABLE affiliate_program_conversion
      ALTER COLUMN visitor_hash DROP NOT NULL,
      DROP CONSTRAINT IF EXISTS program_conversion_hash_check,
      ADD CONSTRAINT program_conversion_hash_check CHECK (
        request_hash ~ '^[a-f0-9]{64}$' AND source_hash ~ '^[a-f0-9]{64}$' AND (visitor_hash IS NULL OR visitor_hash ~ '^[a-f0-9]{64}$')),
      DROP CONSTRAINT IF EXISTS program_conversion_origin_check,
      ADD CONSTRAINT program_conversion_origin_check CHECK (
        (signup_grant_id IS NOT NULL OR visitor_hash IS NOT NULL) AND (signup_grant_id IS NULL OR kind='referral')
        AND (receipt_id IS NULL OR visitor_hash IS NOT NULL))`)
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS program_conversion_source_uq ON affiliate_program_conversion(checkout_id,program_key)`))
    await q.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS program_conversion_owner_page_idx ON affiliate_program_conversion(beneficiary_user_id,created_at,id)`))
    await q.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS program_conversion_buyer_idx ON affiliate_program_conversion(buyer_user_id,program_key)`))
    await q.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS program_conversion_ip_idx ON affiliate_program_conversion(ip_hash,attributed_at)`))
    await q.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS program_conversion_reconcile_idx ON affiliate_program_conversion(created_at,id)`))
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS affiliate_program_conversion_line (
      conversion_id uuid NOT NULL REFERENCES affiliate_program_conversion(id), line_id text NOT NULL, position integer NOT NULL,
      product_id text, vendor_id text, vendor_owner_user_id uuid, net_minor bigint NOT NULL, nominal_minor bigint NOT NULL,
      refunded_net_minor bigint NOT NULL DEFAULT 0, refund_target_minor bigint NOT NULL DEFAULT 0,
      PRIMARY KEY(conversion_id,line_id),
      CONSTRAINT program_conversion_line_value_check CHECK (
        net_minor >= 0 AND nominal_minor BETWEEN 0 AND net_minor AND refunded_net_minor BETWEEN 0 AND net_minor
        AND refund_target_minor BETWEEN 0 AND nominal_minor AND position BETWEEN 0 AND 255 AND line_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$')
    )`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS program_conversion_line_position_uq ON affiliate_program_conversion_line(conversion_id,position)`))
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS affiliate_program_buyer_usage (
      program_key text NOT NULL, buyer_user_id uuid NOT NULL, qualifying_orders integer NOT NULL DEFAULT 0,
      PRIMARY KEY(program_key,buyer_user_id),
      CONSTRAINT program_buyer_usage_check CHECK (qualifying_orders >= 0 AND program_key ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$')
    )`))
  })
}
