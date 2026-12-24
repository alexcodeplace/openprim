import { sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import type { MarketplaceSchema } from '../schema.js'

/** Only this owner's source/version links are created; native account and payout records stay with their owners. */
export async function migrateSellerFinancialRecords<S extends MarketplaceSchema>(q: Querier<S>): Promise<void> {
  await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS seller_earning (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), purchase_id uuid NOT NULL, order_id uuid NOT NULL, buyer_user_id uuid NOT NULL,
    vendor_id uuid NOT NULL REFERENCES vendor(id), owner_user_id uuid NOT NULL, account_id uuid NOT NULL, currency text NOT NULL,
    settlement_policy_ref uuid NOT NULL, source_hash text NOT NULL, original_minor bigint NOT NULL, reversed_minor bigint NOT NULL DEFAULT 0,
    credit_id uuid, paid_at timestamptz(3) NOT NULL, payment_ref text NOT NULL, mature_at timestamptz(3) NOT NULL,
    confirmed_at timestamptz(3), confirmation_ref text, withdrawable_at timestamptz(3), authorization_ref text, created_at timestamptz(3) NOT NULL,
    CONSTRAINT seller_earning_terms_fk FOREIGN KEY(vendor_id,settlement_policy_ref) REFERENCES seller_terms(vendor_id,id),
    CONSTRAINT seller_earning_amount_ck CHECK (original_minor >= 0 AND reversed_minor BETWEEN 0 AND original_minor
      AND ((original_minor = 0 AND credit_id IS NULL) OR (original_minor > 0 AND credit_id IS NOT NULL))),
    CONSTRAINT seller_earning_source_ck CHECK (currency ~ '^[A-Z]{3}$' AND source_hash ~ '^[a-f0-9]{64}$' AND length(payment_ref) BETWEEN 1 AND 200 AND mature_at >= paid_at),
    CONSTRAINT seller_earning_confirmation_ck CHECK ((confirmed_at IS NULL AND confirmation_ref IS NULL)
      OR (confirmed_at IS NOT NULL AND confirmation_ref IS NOT NULL AND confirmed_at >= paid_at)),
    CONSTRAINT seller_earning_authorization_ck CHECK ((withdrawable_at IS NULL AND authorization_ref IS NULL)
      OR (withdrawable_at IS NOT NULL AND authorization_ref IS NOT NULL AND withdrawable_at >= mature_at AND credit_id IS NOT NULL))
  )`))
  await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS seller_earning_source_uq ON seller_earning(purchase_id,vendor_id)`))
  await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS seller_earning_credit_uq ON seller_earning(credit_id) WHERE credit_id IS NOT NULL`))
  await q.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS seller_earning_account_idx ON seller_earning(account_id)`))
  await q.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS seller_earning_vendor_page_idx ON seller_earning(vendor_id,created_at,id)`))
  await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS seller_earning_item (
    earning_id uuid NOT NULL REFERENCES seller_earning(id), item_id text NOT NULL, amount_minor bigint NOT NULL,
    refunded_minor bigint NOT NULL DEFAULT 0, PRIMARY KEY(earning_id,item_id),
    CONSTRAINT seller_earning_item_ck CHECK (length(item_id) BETWEEN 1 AND 128 AND amount_minor >= 0 AND refunded_minor BETWEEN 0 AND amount_minor)
  )`))
  await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS seller_destination (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), vendor_id uuid NOT NULL REFERENCES vendor(id), operation_id text NOT NULL,
    request_hash text NOT NULL, provider text NOT NULL, currency text NOT NULL, recipient_kind text NOT NULL, recipient_id text NOT NULL,
    verified_owner_user_id uuid NOT NULL, verification_ref text NOT NULL, verified_at timestamptz(3) NOT NULL, created_at timestamptz(3) NOT NULL,
    CONSTRAINT seller_destination_identity_ck CHECK (currency ~ '^[A-Z]{3}$' AND provider ~ '^[a-z][a-z0-9-]{1,39}$'
      AND request_hash ~ '^[a-f0-9]{64}$' AND length(operation_id) BETWEEN 1 AND 128 AND length(verification_ref) BETWEEN 1 AND 200),
    CONSTRAINT seller_destination_recipient_ck CHECK (recipient_kind IN ('email','account') AND length(recipient_id) BETWEEN 1 AND 254)
  )`))
  await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS seller_destination_operation_uq ON seller_destination(vendor_id,operation_id)`))
  await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS seller_destination_scope_uq ON seller_destination(vendor_id,currency,id)`))
  await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS seller_destination_current (
    vendor_id uuid NOT NULL, currency text NOT NULL, destination_id uuid NOT NULL, PRIMARY KEY(vendor_id,currency),
    CONSTRAINT seller_destination_current_fk FOREIGN KEY(vendor_id,currency,destination_id) REFERENCES seller_destination(vendor_id,currency,id)
  )`))
  await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS seller_payout (
    payout_id uuid PRIMARY KEY, vendor_id uuid NOT NULL REFERENCES vendor(id), owner_user_id uuid NOT NULL, account_id uuid NOT NULL,
    currency text NOT NULL, operation_id text NOT NULL, request_hash text NOT NULL, destination_id uuid NOT NULL,
    settlement_policy_ref uuid NOT NULL, amount_minor bigint NOT NULL, minimum_minor bigint NOT NULL, created_at timestamptz(3) NOT NULL,
    CONSTRAINT seller_payout_destination_fk FOREIGN KEY(vendor_id,currency,destination_id) REFERENCES seller_destination(vendor_id,currency,id),
    CONSTRAINT seller_payout_terms_fk FOREIGN KEY(vendor_id,settlement_policy_ref) REFERENCES seller_terms(vendor_id,id),
    CONSTRAINT seller_payout_value_ck CHECK (currency ~ '^[A-Z]{3}$' AND request_hash ~ '^[a-f0-9]{64}$'
      AND length(operation_id) BETWEEN 1 AND 128 AND minimum_minor > 0 AND amount_minor >= minimum_minor)
  )`))
  await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS seller_payout_operation_uq ON seller_payout(vendor_id,operation_id)`))
  await q.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS seller_payout_vendor_page_idx ON seller_payout(vendor_id,created_at,payout_id)`))
}
