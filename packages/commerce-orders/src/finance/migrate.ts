import { sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import type { OrdersSchema } from '../schema.js'
import { upgradeOrderFinanceMarkers } from '../migrate.js'
import { safely } from './errors.js'

/** Finance owns only its metadata; root orders and the existing account schema must already exist. */
export async function pushOrderFinanceSchema<S extends OrdersSchema>(q: Querier<S>): Promise<void> {
  await safely(async () => {
    await upgradeOrderFinanceMarkers(q)
    await q.execute(sql`SELECT id FROM ledger_account LIMIT 0`)
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS order_finance (
      order_id uuid PRIMARY KEY REFERENCES "order"(id), request_hash text NOT NULL, charge_key text NOT NULL,
      currency text NOT NULL, provider text, total_minor bigint NOT NULL, external_minor bigint NOT NULL, credit_minor bigint NOT NULL,
      credit_account_id uuid, credit_owner_ref text, credit_reservation_id uuid,
      status text NOT NULL DEFAULT 'unpaid', provider_ref text, paid_at timestamptz(3), created_at timestamptz(3) NOT NULL,
      CONSTRAINT order_finance_identity_check CHECK (request_hash ~ '^[a-f0-9]{64}$' AND currency ~ '^[A-Z]{3}$' AND length(charge_key) BETWEEN 1 AND 200),
      CONSTRAINT order_finance_amount_check CHECK (total_minor >= 0 AND external_minor BETWEEN 0 AND 9007199254740991 AND credit_minor >= 0 AND external_minor + credit_minor = total_minor),
      CONSTRAINT order_finance_source_check CHECK (
        ((external_minor = 0 AND provider IS NULL) OR (external_minor > 0 AND provider IS NOT NULL)) AND
        ((credit_minor = 0 AND credit_account_id IS NULL AND credit_owner_ref IS NULL AND credit_reservation_id IS NULL) OR
         (credit_minor > 0 AND credit_account_id IS NOT NULL AND credit_owner_ref IS NOT NULL AND credit_reservation_id IS NOT NULL))),
      CONSTRAINT order_finance_receipt_check CHECK (
        (status = 'unpaid' AND provider_ref IS NULL AND paid_at IS NULL) OR
        (status = 'paid' AND paid_at IS NOT NULL AND ((external_minor = 0 AND provider_ref IS NULL) OR (external_minor > 0 AND provider_ref IS NOT NULL))))
    )`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS order_finance_charge_key_uq ON order_finance(charge_key)`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS order_finance_credit_reservation_uq ON order_finance(credit_reservation_id) WHERE credit_reservation_id IS NOT NULL`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS order_finance_payment_ref_uq ON order_finance(provider,provider_ref) WHERE provider_ref IS NOT NULL`))
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS order_finance_item (
      order_id uuid NOT NULL REFERENCES order_finance(order_id), item_id text NOT NULL, position integer NOT NULL,
      order_line_id uuid REFERENCES order_line(id), vendor_id text,
      original_net_minor bigint NOT NULL, discount_net_minor bigint NOT NULL, tax_minor bigint NOT NULL,
      platform_tax_minor bigint NOT NULL, vendor_share_minor bigint NOT NULL, reward_budget_minor bigint NOT NULL,
      total_minor bigint NOT NULL, external_minor bigint NOT NULL, credit_minor bigint NOT NULL,
      rate_basis_points integer NOT NULL, rate_jurisdiction text NOT NULL, rate_rule_ref text NOT NULL,
      refunded_minor bigint NOT NULL DEFAULT 0, refunded_vendor_minor bigint NOT NULL DEFAULT 0,
      refunded_tax_minor bigint NOT NULL DEFAULT 0, refunded_net_minor bigint NOT NULL DEFAULT 0,
      refunded_external_minor bigint NOT NULL DEFAULT 0, refunded_credit_minor bigint NOT NULL DEFAULT 0,
      PRIMARY KEY(order_id,item_id),
      CONSTRAINT order_finance_item_identity_check CHECK (length(item_id) BETWEEN 1 AND 128 AND position BETWEEN 0 AND 511 AND rate_basis_points BETWEEN 0 AND 1000000 AND length(rate_jurisdiction) BETWEEN 1 AND 128 AND length(rate_rule_ref) BETWEEN 1 AND 256),
      CONSTRAINT order_finance_item_value_check CHECK (
        original_net_minor >= 0 AND discount_net_minor BETWEEN 0 AND original_net_minor AND tax_minor >= 0
        AND total_minor = original_net_minor - discount_net_minor + tax_minor AND platform_tax_minor BETWEEN 0 AND tax_minor
        AND vendor_share_minor BETWEEN 0 AND total_minor AND (vendor_id IS NOT NULL OR vendor_share_minor = 0)
        AND vendor_share_minor >= tax_minor - platform_tax_minor AND reward_budget_minor BETWEEN 0 AND total_minor - vendor_share_minor - platform_tax_minor
        AND (order_line_id IS NOT NULL OR discount_net_minor = 0)),
      CONSTRAINT order_finance_item_tender_check CHECK (external_minor >= 0 AND credit_minor >= 0 AND external_minor + credit_minor = total_minor),
      CONSTRAINT order_finance_item_refund_check CHECK (
        refunded_minor BETWEEN 0 AND total_minor AND refunded_vendor_minor BETWEEN 0 AND vendor_share_minor
        AND refunded_tax_minor BETWEEN 0 AND tax_minor AND refunded_net_minor BETWEEN 0 AND original_net_minor - discount_net_minor
        AND refunded_tax_minor + refunded_net_minor = refunded_minor AND refunded_external_minor BETWEEN 0 AND external_minor
        AND refunded_credit_minor BETWEEN 0 AND credit_minor AND refunded_external_minor + refunded_credit_minor = refunded_minor)
    )`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS order_finance_item_position_uq ON order_finance_item(order_id,position)`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS order_finance_item_line_uq ON order_finance_item(order_line_id) WHERE order_line_id IS NOT NULL`))
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS order_finance_refund (
      id uuid PRIMARY KEY REFERENCES refund_intent(id), order_id uuid NOT NULL REFERENCES order_finance(order_id),
      operation_id text NOT NULL, request_hash text NOT NULL, actor_user_id uuid, actor_vendor_id text, actor_is_admin boolean NOT NULL,
      currency text NOT NULL, provider text, amount_minor bigint NOT NULL, external_minor bigint NOT NULL, credit_minor bigint NOT NULL,
      state text NOT NULL DEFAULT 'ready', provider_ref text, error_code text, dispatched_at timestamptz(3),
      created_at timestamptz(3) NOT NULL, updated_at timestamptz(3) NOT NULL,
      CONSTRAINT order_finance_refund_identity_check CHECK (length(operation_id) BETWEEN 1 AND 128 AND request_hash ~ '^[a-f0-9]{64}$' AND currency ~ '^[A-Z]{3}$'),
      CONSTRAINT order_finance_refund_value_check CHECK (
        amount_minor > 0 AND external_minor BETWEEN 0 AND 9007199254740991 AND credit_minor >= 0 AND external_minor + credit_minor = amount_minor
        AND ((external_minor = 0 AND provider IS NULL) OR (external_minor > 0 AND provider IS NOT NULL))),
      CONSTRAINT order_finance_refund_state_check CHECK (
        state IN ('ready','submitting','pending','unknown','executed','failed')
        AND ((state = 'ready' AND dispatched_at IS NULL) OR (state <> 'ready' AND dispatched_at IS NOT NULL))),
      CONSTRAINT order_finance_refund_receipt_check CHECK (
        ((state = 'failed' AND error_code IS NOT NULL) OR (state <> 'failed' AND error_code IS NULL)) AND
        ((state = 'executed' AND external_minor > 0 AND provider_ref IS NOT NULL) OR ((state <> 'executed' OR external_minor = 0) AND provider_ref IS NULL)))
    )`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS order_finance_refund_operation_uq ON order_finance_refund(order_id,operation_id)`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS order_finance_refund_active_uq ON order_finance_refund(order_id) WHERE state IN ('ready','submitting','pending','unknown')`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS order_finance_refund_provider_ref_uq ON order_finance_refund(provider,provider_ref) WHERE provider_ref IS NOT NULL`))
    await q.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS order_finance_refund_pending_idx ON order_finance_refund(created_at,id) WHERE state IN ('ready','submitting','pending','unknown')`))
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS order_finance_refund_item (
      refund_id uuid NOT NULL REFERENCES order_finance_refund(id), item_id text NOT NULL, position integer NOT NULL,
      amount_minor bigint NOT NULL, vendor_minor bigint NOT NULL, net_minor bigint NOT NULL, tax_minor bigint NOT NULL,
      external_minor bigint NOT NULL, credit_minor bigint NOT NULL, PRIMARY KEY(refund_id,item_id),
      CONSTRAINT order_finance_refund_item_value_check CHECK (
        amount_minor > 0 AND vendor_minor BETWEEN 0 AND amount_minor AND net_minor >= 0 AND tax_minor >= 0
        AND net_minor + tax_minor = amount_minor AND external_minor >= 0 AND credit_minor >= 0
        AND external_minor + credit_minor = amount_minor AND position BETWEEN 0 AND 255)
    )`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS order_finance_refund_item_position_uq ON order_finance_refund_item(refund_id,position)`))
  })
}
