import { sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import type { PurchaseDbSchema } from './schema.js'
import { safely } from './errors.js'

/** Installs purchase-owned source records after each prerequisite owner applies its own migration. */
export async function pushPurchaseSchema<S extends PurchaseDbSchema>(q: Querier<S>): Promise<void> {
  return safely(async () => {
    await q.execute(sql`SELECT id, finance_managed FROM "order" LIMIT 0`)
    await q.execute(sql`SELECT order_id FROM order_finance LIMIT 0`)
    await q.execute(sql`SELECT id, committed_at FROM stock_reservation LIMIT 0`)
    await q.execute(sql`SELECT id FROM promo_reservation LIMIT 0`)
    await q.execute(sql`SELECT id FROM affiliate_program_conversion LIMIT 0`)
    await q.execute(sql`SELECT id FROM affiliate_welcome_grant LIMIT 0`)
    await q.execute(sql`SELECT shipment_id FROM manual_shipment LIMIT 0`)
    await q.execute(sql`SELECT id FROM outbox LIMIT 0`)
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS purchase_session (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), buyer_user_id uuid NOT NULL, operation_id text NOT NULL,
      request_hash text NOT NULL, promise_hash text, order_id uuid REFERENCES "order"(id),
      market text NOT NULL, market_version text NOT NULL, market_config jsonb NOT NULL,
      currency text NOT NULL, price_mode text NOT NULL, provider text NOT NULL, provider_ref text,
      promotion_reservation_id uuid, state text NOT NULL DEFAULT 'preparing', cancellation_source text, cancellation_code text,
      expires_at timestamptz(3) NOT NULL, created_at timestamptz(3) NOT NULL, updated_at timestamptz(3) NOT NULL,
      committed_at timestamptz(3), paid_at timestamptz(3),
      CONSTRAINT purchase_session_identity_ck CHECK (operation_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' AND request_hash ~ '^[a-f0-9]{64}$' AND currency ~ '^[A-Z]{3}$' AND price_mode IN ('inclusive','exclusive')),
      CONSTRAINT purchase_session_promise_ck CHECK ((state = 'preparing' AND promise_hash IS NULL) OR (state <> 'preparing' AND order_id IS NOT NULL AND promise_hash IS NOT NULL AND promise_hash ~ '^[a-f0-9]{64}$')),
      CONSTRAINT purchase_session_state_ck CHECK (state IN ('preparing','ready','committed','unknown','paid','cancelled') AND ((state = 'paid' AND paid_at IS NOT NULL) OR (state <> 'paid' AND paid_at IS NULL)) AND (state NOT IN ('committed','unknown','paid') OR committed_at IS NOT NULL)),
      CONSTRAINT purchase_session_cancel_ck CHECK ((state = 'cancelled' AND cancellation_source IS NOT NULL AND cancellation_source IN ('ready','provider','account') AND cancellation_code IS NOT NULL) OR (state <> 'cancelled' AND cancellation_source IS NULL AND cancellation_code IS NULL)),
      CONSTRAINT purchase_session_clock_ck CHECK (expires_at > created_at AND (committed_at IS NULL OR committed_at >= created_at) AND (paid_at IS NULL OR paid_at >= committed_at))
    )`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS purchase_session_operation_uq ON purchase_session(buyer_user_id,operation_id)`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS purchase_session_order_uq ON purchase_session(order_id) WHERE order_id IS NOT NULL`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS purchase_session_promotion_uq ON purchase_session(promotion_reservation_id) WHERE promotion_reservation_id IS NOT NULL`))
    await q.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS purchase_session_buyer_page_idx ON purchase_session(buyer_user_id,created_at,id)`))
    await q.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS purchase_session_work_idx ON purchase_session(created_at,id) WHERE state IN ('ready','committed','unknown')`))
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS purchase_line (
      purchase_id uuid NOT NULL REFERENCES purchase_session(id), variant_id uuid NOT NULL, position integer NOT NULL,
      product_id uuid NOT NULL, vendor_id uuid NOT NULL, vendor_owner_user_id uuid NOT NULL,
      title text NOT NULL, sku text NOT NULL, quantity integer NOT NULL, unit_amount_minor bigint NOT NULL, price_mode text NOT NULL,
      fee_basis_points integer NOT NULL, category_ids text[] NOT NULL, tags text[] NOT NULL, order_line_id uuid, stock_reservation_id uuid,
      PRIMARY KEY(purchase_id,variant_id),
      CONSTRAINT purchase_line_value_ck CHECK (quantity > 0 AND position BETWEEN 0 AND 63 AND unit_amount_minor >= 0 AND fee_basis_points BETWEEN 0 AND 10000 AND price_mode IN ('inclusive','exclusive') AND cardinality(category_ids) <= 256 AND cardinality(tags) <= 256)
    )`))
    await q.execute(sql`ALTER TABLE purchase_line ADD COLUMN IF NOT EXISTS settlement_policy_ref uuid`)
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS purchase_line_position_uq ON purchase_line(purchase_id,position)`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS purchase_line_order_line_uq ON purchase_line(order_line_id) WHERE order_line_id IS NOT NULL`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS purchase_line_stock_uq ON purchase_line(stock_reservation_id) WHERE stock_reservation_id IS NOT NULL`))
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS purchase_delivery (
      purchase_id uuid NOT NULL REFERENCES purchase_session(id), vendor_id uuid NOT NULL, position integer NOT NULL,
      service_id text NOT NULL, method text NOT NULL, address jsonb NOT NULL, origin jsonb NOT NULL,
      service_amount_minor bigint NOT NULL, free_threshold_minor bigint, selected_amount_minor bigint NOT NULL,
      qualifying_subtotal_minor bigint NOT NULL, price_mode text NOT NULL, countries text[] NOT NULL,
      fee_basis_points integer NOT NULL, pickup_location_id text, shipment_id uuid,
      PRIMARY KEY(purchase_id,vendor_id),
      CONSTRAINT purchase_delivery_value_ck CHECK (position BETWEEN 0 AND 63 AND service_amount_minor >= 0 AND (free_threshold_minor IS NULL OR free_threshold_minor >= 0) AND selected_amount_minor >= 0 AND qualifying_subtotal_minor >= 0 AND fee_basis_points BETWEEN 0 AND 10000 AND price_mode IN ('inclusive','exclusive') AND cardinality(countries) BETWEEN 1 AND 249),
      CONSTRAINT purchase_delivery_method_ck CHECK ((method = 'delivery' AND pickup_location_id IS NULL) OR (method = 'pickup' AND pickup_location_id IS NOT NULL))
    )`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS purchase_delivery_position_uq ON purchase_delivery(purchase_id,position)`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS purchase_delivery_shipment_uq ON purchase_delivery(shipment_id) WHERE shipment_id IS NOT NULL`))
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS purchase_program (
      purchase_id uuid NOT NULL REFERENCES purchase_session(id), program_key text NOT NULL, position integer NOT NULL,
      source text NOT NULL, policy jsonb NOT NULL, budget_basis_points integer NOT NULL, conversion_id uuid,
      PRIMARY KEY(purchase_id,program_key),
      CONSTRAINT purchase_program_value_ck CHECK (position BETWEEN 0 AND 31 AND budget_basis_points BETWEEN 0 AND 10000 AND source IN ('receipt','signup') AND program_key ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$')
    )`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS purchase_program_position_uq ON purchase_program(purchase_id,position)`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS purchase_program_conversion_uq ON purchase_program(conversion_id) WHERE conversion_id IS NOT NULL`))
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS purchase_program_budget (
      purchase_id uuid NOT NULL, program_key text NOT NULL, variant_id uuid NOT NULL, amount_minor bigint NOT NULL,
      PRIMARY KEY(purchase_id,program_key,variant_id),
      CONSTRAINT purchase_budget_program_fk FOREIGN KEY(purchase_id,program_key) REFERENCES purchase_program(purchase_id,program_key),
      CONSTRAINT purchase_budget_line_fk FOREIGN KEY(purchase_id,variant_id) REFERENCES purchase_line(purchase_id,variant_id),
      CONSTRAINT purchase_budget_amount_ck CHECK (amount_minor >= 0)
    )`))
  })
}
