import { sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import type { InvoiceIssuersSchema } from '../issuers/schema.js'
import { pushSchema as pushInvoices } from '../table.js'
import { safely } from './errors.js'

export async function pushSchema<S extends InvoiceIssuersSchema>(q: Querier<S>): Promise<void> {
  await safely(async () => {
    await q.execute(sql`SELECT id FROM invoice_issuer_connection LIMIT 0`)
    await pushInvoices(q)
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS invoice_prepared_document (
      id uuid PRIMARY KEY, issuer_id uuid NOT NULL REFERENCES invoice_issuer_connection(id), owner_ref text NOT NULL,
      source_type text NOT NULL, source_id text NOT NULL, document_type text NOT NULL, currency text NOT NULL, language text NOT NULL,
      total_minor bigint NOT NULL, tax_minor bigint NOT NULL, original_document_id uuid REFERENCES invoice_prepared_document(id),
      request_hash text NOT NULL, customer_name text NOT NULL, customer_email text, customer_tax_id text, created_at timestamptz(3) NOT NULL,
      CONSTRAINT invoice_prepared_identity_check CHECK (length(owner_ref) BETWEEN 1 AND 200 AND source_type ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' AND source_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' AND request_hash ~ '^[a-f0-9]{64}$' AND currency ~ '^[A-Z]{3}$'),
      CONSTRAINT invoice_prepared_type_check CHECK (document_type IN ('invoice','receipt','invoice_receipt','credit_note') AND ((document_type = 'credit_note' AND original_document_id IS NOT NULL) OR (document_type <> 'credit_note' AND original_document_id IS NULL))),
      CONSTRAINT invoice_prepared_total_check CHECK (total_minor BETWEEN 0 AND 9007199254740991 AND tax_minor BETWEEN 0 AND total_minor)
    )`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS invoice_prepared_source_uq ON invoice_prepared_document(owner_ref,source_type,source_id,document_type)`))
    await q.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS invoice_prepared_owner_idx ON invoice_prepared_document(owner_ref,created_at,id)`))
    await q.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS invoice_prepared_original_idx ON invoice_prepared_document(original_document_id)`))
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS invoice_prepared_line (
      prepared_id uuid NOT NULL REFERENCES invoice_prepared_document(id), position integer NOT NULL, description text NOT NULL,
      quantity integer NOT NULL, unit_amount_minor bigint NOT NULL, tax_treatment text NOT NULL, vat_rate_basis_points integer NOT NULL,
      unit_tax_minor bigint NOT NULL, PRIMARY KEY(prepared_id,position),
      CONSTRAINT invoice_prepared_line_check CHECK (position BETWEEN 0 AND 127 AND quantity > 0 AND unit_amount_minor BETWEEN 0 AND 9007199254740991 AND unit_tax_minor BETWEEN 0 AND unit_amount_minor AND vat_rate_basis_points BETWEEN 0 AND 1000000 AND tax_treatment IN ('inclusive','exempt','zero_rated') AND (tax_treatment='inclusive' OR vat_rate_basis_points=0))
    )`))
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS invoice_prepared_payment (
      prepared_id uuid NOT NULL REFERENCES invoice_prepared_document(id), position integer NOT NULL, method text NOT NULL,
      amount_minor bigint NOT NULL, date text NOT NULL, currency text NOT NULL, reference text, bank_name text, bank_branch text, bank_account text,
      PRIMARY KEY(prepared_id,position),
      CONSTRAINT invoice_prepared_payment_check CHECK (position BETWEEN 0 AND 127 AND amount_minor BETWEEN 1 AND 9007199254740991 AND currency ~ '^[A-Z]{3}$' AND method IN ('cash','bank_transfer','credit_card','cheque','app','other') AND date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
    )`))
  })
}
