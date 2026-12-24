import { migrateSellerFinancialRecords } from './financial-migrate.js'
import { sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import type { MarketplaceSchema } from '../schema.js'
import { safely } from './errors.js'

/** Installs only seller-owned configuration/linkage tables; legacy vendor rows are not fabricated applications. */
export async function pushMarketplaceSettlementSchema<S extends MarketplaceSchema>(q: Querier<S>): Promise<void> {
  await safely(async () => {
    await q.execute(sql`SELECT id, owner_user_id, commission_bps FROM vendor LIMIT 0`)
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS seller_terms (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), vendor_id uuid NOT NULL REFERENCES vendor(id), operation_id text NOT NULL,
      request_hash text NOT NULL, actor_user_id uuid NOT NULL, merchandise_fee_bps integer NOT NULL, shipping_fee_bps integer NOT NULL,
      created_at timestamptz(3) NOT NULL,
      CONSTRAINT seller_terms_value_ck CHECK (operation_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' AND request_hash ~ '^[a-f0-9]{64}$' AND merchandise_fee_bps BETWEEN 0 AND 10000 AND shipping_fee_bps BETWEEN 0 AND 10000)
    )`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS seller_terms_operation_uq ON seller_terms(vendor_id,operation_id)`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS seller_terms_owner_id_uq ON seller_terms(vendor_id,id)`))
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS seller_profile (
      vendor_id uuid PRIMARY KEY REFERENCES vendor(id), application_operation_id text, application_hash text,
      origin jsonb, shipping_fee_bps integer, active_terms_id uuid, created_at timestamptz(3) NOT NULL,
      CONSTRAINT seller_profile_terms_fk FOREIGN KEY(vendor_id,active_terms_id) REFERENCES seller_terms(vendor_id,id),
      CONSTRAINT seller_profile_application_ck CHECK ((application_operation_id IS NULL AND application_hash IS NULL) OR
        (application_operation_id IS NOT NULL AND application_hash IS NOT NULL AND application_operation_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' AND application_hash ~ '^[a-f0-9]{64}$')),
      CONSTRAINT seller_profile_terms_ck CHECK ((active_terms_id IS NULL AND shipping_fee_bps IS NULL) OR
        (active_terms_id IS NOT NULL AND shipping_fee_bps IS NOT NULL AND shipping_fee_bps BETWEEN 0 AND 10000))
    )`))
    await q.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS seller_profile_application_page_idx ON seller_profile(created_at,vendor_id) WHERE application_operation_id IS NOT NULL`))
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS seller_term_rule (
      terms_id uuid NOT NULL REFERENCES seller_terms(id), currency text NOT NULL, hold_seconds integer NOT NULL,
      withdrawal_anchor text NOT NULL, withdrawal_delay_seconds integer NOT NULL, minimum_payout_minor bigint NOT NULL,
      PRIMARY KEY(terms_id,currency),
      CONSTRAINT seller_rule_value_ck CHECK (currency ~ '^[A-Z]{3}$' AND hold_seconds BETWEEN 0 AND 315360000 AND withdrawal_delay_seconds BETWEEN 0 AND 315360000 AND withdrawal_anchor IN ('paid','confirmed') AND minimum_payout_minor > 0)
    )`))
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS seller_service (
      vendor_id uuid NOT NULL REFERENCES vendor(id), service_id text NOT NULL, method text NOT NULL, currency text NOT NULL,
      price_mode text NOT NULL, amount_minor bigint NOT NULL, free_threshold_minor bigint, countries text[] NOT NULL, pickup_location_id text,
      PRIMARY KEY(vendor_id,service_id),
      CONSTRAINT seller_service_value_ck CHECK (service_id ~ '^[A-Za-z0-9_-]{1,128}$' AND currency ~ '^[A-Z]{3}$' AND price_mode IN ('inclusive','exclusive') AND amount_minor >= 0 AND (free_threshold_minor IS NULL OR free_threshold_minor >= 0) AND cardinality(countries) BETWEEN 1 AND 249 AND array_position(countries,NULL) IS NULL),
      CONSTRAINT seller_service_method_ck CHECK ((method = 'delivery' AND pickup_location_id IS NULL) OR (method = 'pickup' AND pickup_location_id IS NOT NULL AND pickup_location_id ~ '^[A-Za-z0-9_-]{1,128}$'))
    )`))
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS seller_review (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), vendor_id uuid NOT NULL REFERENCES vendor(id), operation_id text NOT NULL,
      request_hash text NOT NULL, actor_user_id uuid NOT NULL, action text NOT NULL, reason text NOT NULL, status text NOT NULL, reviewed_at timestamptz(3) NOT NULL,
      CONSTRAINT seller_review_value_ck CHECK (operation_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' AND request_hash ~ '^[a-f0-9]{64}$' AND length(reason) BETWEEN 1 AND 500 AND ((action = 'approve' AND status = 'approved') OR (action = 'suspend' AND status = 'suspended')))
    )`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS seller_review_operation_uq ON seller_review(vendor_id,operation_id)`))
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS seller_account_link (
      vendor_id uuid NOT NULL REFERENCES vendor(id), currency text NOT NULL, account_id uuid NOT NULL, owner_user_id uuid NOT NULL,
      created_at timestamptz(3) NOT NULL, PRIMARY KEY(vendor_id,currency),
      CONSTRAINT seller_account_link_currency_ck CHECK (currency ~ '^[A-Z]{3}$')
    )`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS seller_account_link_account_uq ON seller_account_link(account_id)`))
    await migrateSellerFinancialRecords(q)
  })
}
