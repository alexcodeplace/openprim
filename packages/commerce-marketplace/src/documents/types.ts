import type { PostgresTransaction } from '@openprim/db'
import type { CustomerParty, DocumentType, InvoiceDocumentResult, InvoiceError } from '@openprim/invoicing'
import type { InvoiceDocumentCursor, PreparedInvoiceDocument } from '@openprim/invoicing/documents'
import type { PurchaseComposition } from '../purchase.js'
import type { MarketplaceDocumentsSchema } from './schema.js'

export interface MarketplaceInvoiceScope { marketplaceKey: string }
export type MarketplaceIssuerAudience = 'seller' | 'platform'
export interface MarketplaceDocumentRule {
  currency: string
  language: string
  mode: 'seller' | 'platform'
  documentType: 'invoice' | 'invoice_receipt'
  platformIssuerId: string | null
  externalPaymentMethod: 'cash' | 'bank_transfer' | 'credit_card' | 'app' | 'other'
}
export interface MarketplaceDocumentPolicy extends MarketplaceInvoiceScope { version: string; rules: readonly MarketplaceDocumentRule[] }
export interface MarketplaceBuyerPartyReader<S extends MarketplaceDocumentsSchema> {
  readBuyerParty(tx: PostgresTransaction<S>, userId: string): Promise<CustomerParty | null>
}
export interface MarketplaceDocumentDependencies<S extends MarketplaceDocumentsSchema> {
  purchase: PurchaseComposition<S>
  policy: MarketplaceDocumentPolicy
  parties: MarketplaceBuyerPartyReader<S>
}
export interface SelectSellerInvoiceIssuerInput { operationId: string; issuerId: string; currency: string; language: string }
export interface SellerInvoiceSelection { id: string; vendorId: string; issuerId: string; currency: string; language: string; createdAt: Date }
export interface MarketplaceDocumentReceipt {
  id: string
  issuerId: string
  documentType: DocumentType
  currency: string
  language: string
  totalMinor: bigint
  originalDocumentId: string | null
  createdAt: Date
  state: PreparedInvoiceDocument['state']
  result: InvoiceDocumentResult | null
}
export interface MarketplaceDocument {
  id: string
  purchaseId: string
  orderId: string
  buyerUserId: string
  vendorId: string | null
  refundId: string | null
  document: MarketplaceDocumentReceipt
}
export interface MarketplaceDocumentBatch { purchaseId: string; items: MarketplaceDocument[] }
export interface MarketplaceDocumentListInput { limit: number; cursor?: InvoiceDocumentCursor; purchaseId?: string }
export interface MarketplaceDocumentPage { items: MarketplaceDocument[]; nextCursor: InvoiceDocumentCursor | null }
export interface MarketplaceDocumentIssueResult { document: MarketplaceDocument; error: InvoiceError | null }
