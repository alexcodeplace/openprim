export type DocumentTaxTreatment = 'exclusive' | 'inclusive' | 'exempt' | 'zero_rated'

export type DocumentType = 'invoice' | 'receipt' | 'invoice_receipt' | 'credit_note'

export type PaymentMethod = 'cash' | 'bank_transfer' | 'credit_card' | 'cheque' | 'app' | 'other'

export interface DocumentPayment {
  method: PaymentMethod
  amountMinor: bigint
  date: string
  currency: string
  reference?: string
  bankName?: string
  bankBranch?: string
  bankAccount?: string
}

export interface CustomerParty {
  name: string
  email?: string
  taxId?: string
}

export interface DocumentLineItem {
  description: string
  qty: number
  unitAmountMinor: bigint
  taxTreatment: DocumentTaxTreatment
  vatRateBasisPoints: number
}

export interface DocumentSpec {
  customer: CustomerParty
  lineItems: DocumentLineItem[]
  currency: string
  idempotencyKey: string
  docType: DocumentType
  lang?: string
  payments?: DocumentPayment[]
}

export interface InvoiceDocumentResult {
  documentId: string
  documentNumber: string
  documentUrl: string
}
