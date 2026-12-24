import { sql } from 'drizzle-orm'
import { bigint, check, foreignKey, index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { invoiceIssuerConnection, invoiceIssuersSchema, type InvoiceIssuersSchema } from '../issuers/schema.js'
import { invoiceDocumentRecord } from '../table.js'
import type { DocumentType, DocumentTaxTreatment, PaymentMethod } from '../types.js'

export { invoiceDocumentRecord }
export const preparedInvoiceDocument = pgTable('invoice_prepared_document', {
  id: uuid('id').primaryKey(), issuerId: uuid('issuer_id').notNull().references(() => invoiceIssuerConnection.id),
  ownerRef: text('owner_ref').notNull(), sourceType: text('source_type').notNull(), sourceId: text('source_id').notNull(),
  documentType: text('document_type').$type<DocumentType>().notNull(), currency: text('currency').notNull(), language: text('language').notNull(),
  totalMinor: bigint('total_minor', { mode: 'bigint' }).notNull(), taxMinor: bigint('tax_minor', { mode: 'bigint' }).notNull(),
  originalDocumentId: uuid('original_document_id'), requestHash: text('request_hash').notNull(),
  customerName: text('customer_name').notNull(), customerEmail: text('customer_email'), customerTaxId: text('customer_tax_id'),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
}, t => [
  foreignKey({ columns: [t.originalDocumentId], foreignColumns: [t.id], name: 'invoice_prepared_original_fk' }),
  uniqueIndex('invoice_prepared_source_uq').on(t.ownerRef, t.sourceType, t.sourceId, t.documentType),
  index('invoice_prepared_owner_idx').on(t.ownerRef, t.createdAt, t.id),
  index('invoice_prepared_original_idx').on(t.originalDocumentId),
  check('invoice_prepared_identity_check', sql`length(${t.ownerRef}) BETWEEN 1 AND 200 AND ${t.sourceType} ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' AND ${t.sourceId} ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' AND ${t.requestHash} ~ '^[a-f0-9]{64}$' AND ${t.currency} ~ '^[A-Z]{3}$'`),
  check('invoice_prepared_type_check', sql`${t.documentType} IN ('invoice','receipt','invoice_receipt','credit_note') AND ((${t.documentType} = 'credit_note' AND ${t.originalDocumentId} IS NOT NULL) OR (${t.documentType} <> 'credit_note' AND ${t.originalDocumentId} IS NULL))`),
  check('invoice_prepared_total_check', sql`${t.totalMinor} BETWEEN 0 AND 9007199254740991 AND ${t.taxMinor} BETWEEN 0 AND ${t.totalMinor}`),
])
export const preparedInvoiceLine = pgTable('invoice_prepared_line', {
  preparedId: uuid('prepared_id').notNull().references(() => preparedInvoiceDocument.id), position: integer('position').notNull(),
  description: text('description').notNull(), quantity: integer('quantity').notNull(), unitAmountMinor: bigint('unit_amount_minor', { mode: 'bigint' }).notNull(),
  taxTreatment: text('tax_treatment').$type<DocumentTaxTreatment>().notNull(), vatRateBasisPoints: integer('vat_rate_basis_points').notNull(),
  unitTaxMinor: bigint('unit_tax_minor', { mode: 'bigint' }).notNull(),
}, t => [
  primaryKey({ columns: [t.preparedId, t.position] }),
  check('invoice_prepared_line_check', sql`${t.position} BETWEEN 0 AND 127 AND ${t.quantity} > 0 AND ${t.unitAmountMinor} BETWEEN 0 AND 9007199254740991 AND ${t.unitTaxMinor} BETWEEN 0 AND ${t.unitAmountMinor} AND ${t.vatRateBasisPoints} BETWEEN 0 AND 1000000 AND ${t.taxTreatment} IN ('inclusive','exempt','zero_rated') AND (${t.taxTreatment}='inclusive' OR ${t.vatRateBasisPoints}=0)`),
])
export const preparedInvoicePayment = pgTable('invoice_prepared_payment', {
  preparedId: uuid('prepared_id').notNull().references(() => preparedInvoiceDocument.id), position: integer('position').notNull(),
  method: text('method').$type<PaymentMethod>().notNull(), amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
  date: text('date').notNull(), currency: text('currency').notNull(), reference: text('reference'), bankName: text('bank_name'), bankBranch: text('bank_branch'), bankAccount: text('bank_account'),
}, t => [
  primaryKey({ columns: [t.preparedId, t.position] }),
  check('invoice_prepared_payment_check', sql`${t.position} BETWEEN 0 AND 127 AND ${t.amountMinor} BETWEEN 1 AND 9007199254740991 AND ${t.currency} ~ '^[A-Z]{3}$' AND ${t.method} IN ('cash','bank_transfer','credit_card','cheque','app','other') AND ${t.date} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`),
])
export type InvoiceDocumentsSchema = InvoiceIssuersSchema & {
  invoiceDocumentRecord: typeof invoiceDocumentRecord
  preparedInvoiceDocument: typeof preparedInvoiceDocument
  preparedInvoiceLine: typeof preparedInvoiceLine
  preparedInvoicePayment: typeof preparedInvoicePayment
}
export const invoiceDocumentsSchema: InvoiceDocumentsSchema = {
  ...invoiceIssuersSchema, invoiceDocumentRecord, preparedInvoiceDocument, preparedInvoiceLine, preparedInvoicePayment,
}
