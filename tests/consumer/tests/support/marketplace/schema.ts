import { bigint, boolean, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { cartSchema } from '@openprim/commerce-cart/store-db'
import { marketplaceDocumentsSchema } from '@openprim/commerce-marketplace/documents'
import type { InvoiceDocumentResult } from '@openprim/invoicing'

// Independently owned source facts only. All stock, funding and earning tables belong to the modules.
export const customer = pgTable('blueprint_customer', {
  id: uuid('id').primaryKey(), name: text('name').notNull(), email: text('email').notNull().unique(),
  status: text('status').$type<'active' | 'suspended' | 'closed'>().notNull(), isMember: boolean('is_member').notNull(),
  phoneIndex: text('phone_index'), emailIndex: text('email_index'), visitorRef: text('visitor_ref'),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
})
export const registration = pgTable('blueprint_registration', {
  userId: uuid('user_id').primaryKey().references(() => customer.id), eventId: text('event_id').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
  receiptId: uuid('receipt_id'), visitorRef: text('visitor_ref'), botScore: integer('bot_score'),
})
export const card = pgTable('blueprint_card', {
  userId: uuid('user_id').notNull().references(() => customer.id), fingerprint: text('fingerprint').notNull(),
})
export const chargeReceipt = pgTable('blueprint_provider_charge', {
  key: text('key').primaryKey(), ref: text('ref').notNull().unique(), amount: bigint('amount', { mode: 'bigint' }).notNull(),
  currency: text('currency').notNull(), settledAt: timestamp('settled_at', { withTimezone: true, precision: 3 }).notNull(),
})
export const refundReceipt = pgTable('blueprint_provider_refund', {
  key: text('key').primaryKey(), chargeKey: text('charge_key').notNull().references(() => chargeReceipt.key),
  ref: text('ref').notNull().unique(), amount: bigint('amount', { mode: 'bigint' }).notNull(), currency: text('currency').notNull(),
})
export const invoiceAccount = pgTable('blueprint_invoice_account', {
  key: text('key').primaryKey(), identity: text('identity').notNull().unique(),
})
export const invoiceReceipt = pgTable('blueprint_invoice_receipt', {
  key: text('key').primaryKey(), accountKey: text('account_key').notNull().references(() => invoiceAccount.key),
  originalSpec: text('original_spec').notNull(), currency: text('currency').notNull(), documentType: text('document_type').notNull(),
  totalMinor: bigint('total_minor', { mode: 'bigint' }).notNull(), result: jsonb('result').$type<InvoiceDocumentResult>().notNull(),
})
export const payoutReceipt = pgTable('blueprint_provider_payout', {
  payoutId: uuid('payout_id').primaryKey(), original: text('original').notNull(), providerRef: text('provider_ref').notNull().unique(),
  paid: boolean('paid').notNull().default(false),
})
export const blueprintSchema = { ...marketplaceDocumentsSchema, ...cartSchema, customer, registration, card,
  chargeReceipt, refundReceipt, invoiceAccount, invoiceReceipt, payoutReceipt }
export type BlueprintSchema = typeof blueprintSchema
