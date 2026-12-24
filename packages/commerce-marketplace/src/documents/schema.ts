import { sql } from 'drizzle-orm'
import { bigint, check, index, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { invoiceDocumentsSchema, preparedInvoiceDocument, type InvoiceDocumentsSchema } from '@openprim/invoicing/documents'
import { invoiceIssuerConnection } from '@openprim/invoicing/issuers'
import { purchaseSession } from '../purchase.js'
import { order, refundIntent } from '@openprim/commerce-orders'
import { vendor } from '../schema.js'
import { marketplaceSettlementSchema, type MarketplaceSettlementSchema } from '../settlement/schema.js'
import type { MarketplaceDocumentRule } from './types.js'

export const marketplaceInvoiceSelection = pgTable('marketplace_invoice_selection', {
  id: uuid('id').primaryKey().defaultRandom(), vendorId: uuid('vendor_id').notNull().references(() => vendor.id),
  marketplaceKey: text('marketplace_key').notNull(), operationId: text('operation_id').notNull(), ownerUserId: uuid('owner_user_id').notNull(),
  issuerId: uuid('issuer_id').notNull().references(() => invoiceIssuerConnection.id), currency: text('currency').notNull(), language: text('language').notNull(),
  requestHash: text('request_hash').notNull(), createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
}, t => [uniqueIndex('marketplace_invoice_selection_op_uq').on(t.vendorId, t.marketplaceKey, t.operationId),
  check('marketplace_invoice_selection_check', sql`length(${t.marketplaceKey}) BETWEEN 1 AND 32 AND length(${t.operationId}) BETWEEN 1 AND 128 AND ${t.currency} ~ '^[A-Z]{3}$' AND length(${t.language}) BETWEEN 2 AND 35 AND ${t.requestHash} ~ '^[a-f0-9]{64}$'`),
])
export const marketplaceInvoiceCurrent = pgTable('marketplace_invoice_current', {
  vendorId: uuid('vendor_id').notNull().references(() => vendor.id), marketplaceKey: text('marketplace_key').notNull(),
  currency: text('currency').notNull(), selectionId: uuid('selection_id').notNull().references(() => marketplaceInvoiceSelection.id),
}, t => [primaryKey({ columns: [t.vendorId, t.marketplaceKey, t.currency] })])
export const purchaseInvoicePlan = pgTable('purchase_invoice_plan', {
  id: uuid('id').primaryKey().defaultRandom(), purchaseId: uuid('purchase_id').notNull().references(() => purchaseSession.id),
  orderId: uuid('order_id').notNull().references(() => order.id), buyerUserId: uuid('buyer_user_id').notNull(),
  marketplaceKey: text('marketplace_key').notNull(), policyVersion: text('policy_version').notNull(),
  scopeKey: text('scope_key').notNull(), vendorId: uuid('vendor_id').references(() => vendor.id), sellerOwnerUserId: uuid('seller_owner_user_id'),
  issuerId: uuid('issuer_id').notNull().references(() => invoiceIssuerConnection.id),
  currency: text('currency').notNull(), language: text('language').notNull(),
  ruleMode: text('rule_mode').$type<'seller' | 'platform'>().notNull(),
  documentType: text('document_type').$type<'invoice' | 'invoice_receipt'>().notNull(),
  externalPaymentMethod: text('external_payment_method').$type<MarketplaceDocumentRule['externalPaymentMethod']>().notNull(),
  customerName: text('customer_name').notNull(), customerEmail: text('customer_email'), customerTaxId: text('customer_tax_id'),
  totalMinor: bigint('total_minor', { mode: 'bigint' }).notNull(), taxMinor: bigint('tax_minor', { mode: 'bigint' }).notNull(),
  sourceHash: text('source_hash').notNull(), createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
}, t => [
  uniqueIndex('purchase_invoice_plan_slice_uq').on(t.purchaseId, t.scopeKey),
  index('purchase_invoice_plan_order_idx').on(t.orderId),
  check('purchase_invoice_plan_scope_check', sql`(${t.ruleMode}='platform' AND ${t.scopeKey}='platform' AND ${t.vendorId} IS NULL AND ${t.sellerOwnerUserId} IS NULL) OR (${t.ruleMode}='seller' AND ${t.vendorId} IS NOT NULL AND ${t.sellerOwnerUserId} IS NOT NULL AND ${t.scopeKey}=${t.vendorId}::text)`),
  check('purchase_invoice_plan_value_check', sql`${t.totalMinor} BETWEEN 0 AND 9007199254740991 AND ${t.taxMinor} BETWEEN 0 AND ${t.totalMinor} AND ${t.currency} ~ '^[A-Z]{3}$' AND ${t.sourceHash} ~ '^[a-f0-9]{64}$'`),
  check('purchase_invoice_plan_rule_check', sql`${t.documentType} IN ('invoice','invoice_receipt') AND ${t.externalPaymentMethod} IN ('cash','bank_transfer','credit_card','app','other') AND length(${t.marketplaceKey}) BETWEEN 1 AND 32 AND length(${t.policyVersion}) BETWEEN 1 AND 128 AND length(${t.language}) BETWEEN 2 AND 35 AND length(${t.customerName}) BETWEEN 1 AND 300`),
])
export const marketplaceInvoiceDocument = pgTable('marketplace_invoice_document', {
  id: uuid('id').primaryKey().references(() => preparedInvoiceDocument.id), planId: uuid('plan_id').notNull().references(() => purchaseInvoicePlan.id),
  marketplaceKey: text('marketplace_key').notNull(), purchaseId: uuid('purchase_id').notNull().references(() => purchaseSession.id),
  orderId: uuid('order_id').notNull().references(() => order.id), buyerUserId: uuid('buyer_user_id').notNull(),
  vendorId: uuid('vendor_id').references(() => vendor.id), sellerOwnerUserId: uuid('seller_owner_user_id'),
  refundId: uuid('refund_id').references(() => refundIntent.id), kind: text('kind').$type<'sale' | 'refund'>().notNull(),
  sourceDocumentHash: text('source_document_hash').notNull(), preparedRequestHash: text('prepared_request_hash').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
}, t => [
  uniqueIndex('marketplace_invoice_document_sale_uq').on(t.planId).where(sql`${t.kind}='sale'`),
  uniqueIndex('marketplace_invoice_document_refund_uq').on(t.planId, t.refundId).where(sql`${t.kind}='refund'`),
  index('marketplace_invoice_document_page_idx').on(t.marketplaceKey, t.createdAt, t.id),
  index('marketplace_invoice_document_buyer_idx').on(t.buyerUserId, t.marketplaceKey),
  index('marketplace_invoice_document_seller_idx').on(t.sellerOwnerUserId, t.marketplaceKey),
  check('marketplace_invoice_document_scope_check', sql`((${t.kind}='sale' AND ${t.refundId} IS NULL) OR (${t.kind}='refund' AND ${t.refundId} IS NOT NULL)) AND ((${t.vendorId} IS NULL)=(${t.sellerOwnerUserId} IS NULL))`),
  check('marketplace_invoice_document_hash_check', sql`${t.sourceDocumentHash} ~ '^[a-f0-9]{64}$' AND ${t.preparedRequestHash} ~ '^[a-f0-9]{64}$'`),
])
export type MarketplaceDocumentsSchema = MarketplaceSettlementSchema & InvoiceDocumentsSchema & {
  marketplaceInvoiceSelection: typeof marketplaceInvoiceSelection
  marketplaceInvoiceCurrent: typeof marketplaceInvoiceCurrent
  purchaseInvoicePlan: typeof purchaseInvoicePlan
  marketplaceInvoiceDocument: typeof marketplaceInvoiceDocument
}
export const marketplaceDocumentsSchema: MarketplaceDocumentsSchema = { ...marketplaceSettlementSchema, ...invoiceDocumentsSchema,
  marketplaceInvoiceSelection, marketplaceInvoiceCurrent, purchaseInvoicePlan, marketplaceInvoiceDocument }
