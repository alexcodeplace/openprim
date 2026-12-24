import { sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import type { MarketplaceDocumentsSchema } from './schema.js'
import { safely } from './errors.js'

/** Owns only marketplace invoice metadata. Install native purchase, seller and invoice schemas first. */
export async function pushMarketplaceDocumentsSchema<S extends MarketplaceDocumentsSchema>(q: Querier<S>): Promise<void> {
  await safely(async () => {
    await q.execute(sql`SELECT id FROM vendor LIMIT 0`)
    await q.execute(sql`SELECT id FROM purchase_session LIMIT 0`)
    await q.execute(sql`SELECT id FROM invoice_issuer_connection LIMIT 0`)
    await q.execute(sql`SELECT id FROM invoice_prepared_document LIMIT 0`)
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS marketplace_invoice_selection (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), vendor_id uuid NOT NULL REFERENCES vendor(id),
      marketplace_key text NOT NULL, operation_id text NOT NULL, owner_user_id uuid NOT NULL,
      issuer_id uuid NOT NULL REFERENCES invoice_issuer_connection(id), currency text NOT NULL, language text NOT NULL,
      request_hash text NOT NULL, created_at timestamptz(3) NOT NULL,
      CONSTRAINT marketplace_invoice_selection_check CHECK (length(marketplace_key) BETWEEN 1 AND 32 AND length(operation_id) BETWEEN 1 AND 128
        AND currency ~ '^[A-Z]{3}$' AND length(language) BETWEEN 2 AND 35 AND request_hash ~ '^[a-f0-9]{64}$')
    )`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS marketplace_invoice_selection_op_uq ON marketplace_invoice_selection(vendor_id,marketplace_key,operation_id)`))
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS marketplace_invoice_current (
      vendor_id uuid NOT NULL REFERENCES vendor(id), marketplace_key text NOT NULL, currency text NOT NULL,
      selection_id uuid NOT NULL REFERENCES marketplace_invoice_selection(id), PRIMARY KEY(vendor_id,marketplace_key,currency)
    )`))
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS purchase_invoice_plan (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), purchase_id uuid NOT NULL REFERENCES purchase_session(id),
      order_id uuid NOT NULL REFERENCES "order"(id), buyer_user_id uuid NOT NULL, marketplace_key text NOT NULL, policy_version text NOT NULL,
      scope_key text NOT NULL, vendor_id uuid REFERENCES vendor(id), seller_owner_user_id uuid,
      issuer_id uuid NOT NULL REFERENCES invoice_issuer_connection(id), currency text NOT NULL, language text NOT NULL,
      rule_mode text NOT NULL, document_type text NOT NULL, external_payment_method text NOT NULL,
      customer_name text NOT NULL, customer_email text, customer_tax_id text,
      total_minor bigint NOT NULL, tax_minor bigint NOT NULL, source_hash text NOT NULL, created_at timestamptz(3) NOT NULL,
      CONSTRAINT purchase_invoice_plan_scope_check CHECK (
        (rule_mode='platform' AND scope_key='platform' AND vendor_id IS NULL AND seller_owner_user_id IS NULL) OR
        (rule_mode='seller' AND vendor_id IS NOT NULL AND seller_owner_user_id IS NOT NULL AND scope_key=vendor_id::text)),
      CONSTRAINT purchase_invoice_plan_value_check CHECK (total_minor BETWEEN 0 AND 9007199254740991 AND tax_minor BETWEEN 0 AND total_minor
        AND currency ~ '^[A-Z]{3}$' AND source_hash ~ '^[a-f0-9]{64}$'),
      CONSTRAINT purchase_invoice_plan_rule_check CHECK (document_type IN ('invoice','invoice_receipt') AND external_payment_method IN ('cash','bank_transfer','credit_card','app','other')
        AND length(marketplace_key) BETWEEN 1 AND 32 AND length(policy_version) BETWEEN 1 AND 128 AND length(language) BETWEEN 2 AND 35 AND length(customer_name) BETWEEN 1 AND 300)
    )`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS purchase_invoice_plan_slice_uq ON purchase_invoice_plan(purchase_id,scope_key)`))
    await q.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS purchase_invoice_plan_order_idx ON purchase_invoice_plan(order_id)`))
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS marketplace_invoice_document (
      id uuid PRIMARY KEY REFERENCES invoice_prepared_document(id), plan_id uuid NOT NULL REFERENCES purchase_invoice_plan(id),
      marketplace_key text NOT NULL, purchase_id uuid NOT NULL REFERENCES purchase_session(id), order_id uuid NOT NULL REFERENCES "order"(id),
      buyer_user_id uuid NOT NULL, vendor_id uuid REFERENCES vendor(id), seller_owner_user_id uuid,
      refund_id uuid REFERENCES refund_intent(id), kind text NOT NULL, source_document_hash text NOT NULL, prepared_request_hash text NOT NULL,
      created_at timestamptz(3) NOT NULL,
      CONSTRAINT marketplace_invoice_document_scope_check CHECK (((kind='sale' AND refund_id IS NULL) OR (kind='refund' AND refund_id IS NOT NULL))
        AND ((vendor_id IS NULL)=(seller_owner_user_id IS NULL))),
      CONSTRAINT marketplace_invoice_document_hash_check CHECK (source_document_hash ~ '^[a-f0-9]{64}$' AND prepared_request_hash ~ '^[a-f0-9]{64}$')
    )`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS marketplace_invoice_document_sale_uq ON marketplace_invoice_document(plan_id) WHERE kind='sale'`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS marketplace_invoice_document_refund_uq ON marketplace_invoice_document(plan_id,refund_id) WHERE kind='refund'`))
    await q.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS marketplace_invoice_document_page_idx ON marketplace_invoice_document(marketplace_key,created_at,id)`))
    await q.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS marketplace_invoice_document_buyer_idx ON marketplace_invoice_document(buyer_user_id,marketplace_key)`))
    await q.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS marketplace_invoice_document_seller_idx ON marketplace_invoice_document(seller_owner_user_id,marketplace_key)`))
  })
}
