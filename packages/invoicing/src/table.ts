import { sql } from 'drizzle-orm'
import { pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import type { Querier, Schema } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'

/** One row for each invoice that was issued, or is being issued right now. */
export const invoiceDocumentRecord = pgTable('invoice_document', {
  id: uuid('id').primaryKey().defaultRandom(), idempotencyKey: text('idempotency_key').notNull(),
  documentId: text('document_id').notNull(), documentNumber: text('document_number').notNull(), documentUrl: text('document_url').notNull(),
  claimToken: text('claim_token'), providerCalledAt: timestamp('provider_called_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [uniqueIndex('invoice_document_idempotency_key_uq').on(t.idempotencyKey)])

export const invoicingSchema = { invoiceDocumentRecord }

/** Makes the table that `issueInvoice` needs. One that you made yourself keeps its rows, and this throws when it doesn't fit. */
export async function pushSchema<S extends Schema>(db: Querier<S>): Promise<void> {
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS invoice_document (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), idempotency_key text NOT NULL UNIQUE,
    document_id text NOT NULL, document_number text NOT NULL, document_url text NOT NULL,
    claim_token text, provider_called_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
  )`))
  // One statement, so that a table that doesn't fit stays as it was. It saves what `issueInvoice` saves first, and takes it back.
  await db.execute(sql`DO $$ BEGIN
    ALTER TABLE invoice_document ADD COLUMN IF NOT EXISTS claim_token text, ADD COLUMN IF NOT EXISTS provider_called_at timestamptz;
    BEGIN
      INSERT INTO invoice_document (idempotency_key, document_id, document_number, document_url, claim_token)
        VALUES ('openprim check', '', '', '', '00000000-0000-4000-8000-000000000000')
        ON CONFLICT (idempotency_key) DO UPDATE SET created_at = now(), provider_called_at = NULL;
      RAISE EXCEPTION 'take it back' USING ERRCODE = 'OP001';
    EXCEPTION WHEN SQLSTATE 'OP001' THEN NULL;
    END;
  END $$`)
}
