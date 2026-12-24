import { sql } from 'drizzle-orm'
import { boolean, check, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'

export const invoiceIssuerConnection = pgTable('invoice_issuer_connection', {
  id: uuid('id').primaryKey(), ownerRef: text('owner_ref').notNull(), operationId: text('operation_id').notNull(),
  provider: text('provider').notNull(), credentialRef: text('credential_ref').notNull(), keyId: text('key_id').notNull(),
  credentialEnvelope: text('credential_envelope').notNull(), currencies: text('currencies').array().notNull(),
  languages: text('languages').array().notNull(), active: boolean('active').notNull().default(true),
  verifiedAt: timestamp('verified_at', { withTimezone: true, precision: 3 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
}, t => [
  uniqueIndex('invoice_issuer_operation_uq').on(t.ownerRef, t.operationId),
  index('invoice_issuer_owner_page_idx').on(t.ownerRef, t.createdAt, t.id),
  check('invoice_issuer_identity_check', sql`length(${t.ownerRef}) BETWEEN 1 AND 200 AND ${t.operationId} ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' AND ${t.provider} ~ '^[a-z][a-z0-9-]{0,63}$' AND length(${t.credentialRef}) BETWEEN 1 AND 200`),
  check('invoice_issuer_secret_check', sql`${t.keyId} ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$' AND length(${t.credentialEnvelope}) BETWEEN 40 AND 90000 AND ${t.credentialEnvelope} ~ '^([A-Za-z0-9][A-Za-z0-9_.:-]{0,63}[.])?[A-Za-z0-9+/_-]+={0,2}$'`),
  check('invoice_issuer_options_check', sql`cardinality(${t.currencies}) BETWEEN 1 AND 32 AND cardinality(${t.languages}) BETWEEN 1 AND 32 AND array_position(${t.currencies},NULL) IS NULL AND array_position(${t.languages},NULL) IS NULL`),
  check('invoice_issuer_time_check', sql`${t.createdAt} >= ${t.verifiedAt}`),
])
export type InvoiceIssuersSchema = { invoiceIssuerConnection: typeof invoiceIssuerConnection }
export const invoiceIssuersSchema: InvoiceIssuersSchema = { invoiceIssuerConnection }
