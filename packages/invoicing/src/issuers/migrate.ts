import { sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import type { InvoiceIssuersSchema } from './schema.js'
import { safely } from './errors.js'

export async function pushSchema<S extends InvoiceIssuersSchema>(q: Querier<S>): Promise<void> {
  await safely(async () => {
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS invoice_issuer_connection (
      id uuid PRIMARY KEY, owner_ref text NOT NULL, operation_id text NOT NULL, provider text NOT NULL,
      credential_ref text NOT NULL, key_id text NOT NULL, credential_envelope text NOT NULL,
      currencies text[] NOT NULL, languages text[] NOT NULL, active boolean NOT NULL DEFAULT true,
      verified_at timestamptz(3) NOT NULL, created_at timestamptz(3) NOT NULL,
      CONSTRAINT invoice_issuer_identity_check CHECK (length(owner_ref) BETWEEN 1 AND 200 AND operation_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' AND provider ~ '^[a-z][a-z0-9-]{0,63}$' AND length(credential_ref) BETWEEN 1 AND 200),
      CONSTRAINT invoice_issuer_options_check CHECK (cardinality(currencies) BETWEEN 1 AND 32 AND cardinality(languages) BETWEEN 1 AND 32 AND array_position(currencies,NULL) IS NULL AND array_position(languages,NULL) IS NULL),
      CONSTRAINT invoice_issuer_time_check CHECK (created_at >= verified_at)
    )`))
    // Secrets are saved with the name of their key in front, which the check of earlier versions refuses.
    await q.execute(sql`ALTER TABLE invoice_issuer_connection DROP CONSTRAINT IF EXISTS invoice_issuer_envelope_check`)
    await q.execute(sql`DO $$ BEGIN
      ALTER TABLE invoice_issuer_connection ADD CONSTRAINT invoice_issuer_secret_check CHECK (
        key_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$' AND length(credential_envelope) BETWEEN 40 AND 90000
        AND credential_envelope ~ '^([A-Za-z0-9][A-Za-z0-9_.:-]{0,63}[.])?[A-Za-z0-9+/_-]+={0,2}$'
      ); EXCEPTION WHEN duplicate_object THEN NULL; END $$`)
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS invoice_issuer_operation_uq ON invoice_issuer_connection(owner_ref,operation_id)`))
    await q.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS invoice_issuer_owner_page_idx ON invoice_issuer_connection(owner_ref,created_at,id)`))
  })
}
