import { extractVat, fromBasisPoints } from '@openprim/tax/rates-table'
import type { CustomerParty, DocumentLineItem, DocumentPayment, DocumentSpec, InvoiceDocumentResult } from '../types.js'
import { readCursor } from '../cursor.js'
import { validatePaymentEvidence } from '../payment-evidence.js'
import type { PrepareInvoiceDocumentInput } from './types.js'
import { invalid, InvoiceDocumentError } from './errors.js'

const encoder = new TextEncoder()
export const MAX_MINOR = BigInt(Number.MAX_SAFE_INTEGER)
export function object(value: unknown, field: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) invalid(field)
}
export function text(value: unknown, field: string, max = 200): string {
  if (typeof value !== 'string' || !value.length || value.length > max || value.trim() !== value
    || /[\x00-\x1f\x7f\ud800-\udfff]/u.test(value)) invalid(field)
  return value
}
export function id(value: unknown, field: string): string {
  const result = text(value, field, 128)
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(result)) invalid(field)
  return result
}
export function uuid(value: unknown, field: string): string {
  const result = text(value, field, 36)
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(result)) invalid(field)
  return result.toLowerCase()
}
export function currency(value: unknown): string {
  const result = text(value, 'currency', 3)
  if (!/^[A-Z]{3}$/.test(result)) invalid('currency')
  return result
}
export function amount(value: unknown, field: string, positive = false): bigint {
  if (typeof value !== 'bigint' || value < (positive ? 1n : 0n) || value > MAX_MINOR) invalid(field)
  return value
}
export function integer(value: unknown, field: string, max = 2147483647, min = 1): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) invalid(field)
  return value
}
export function date(value: unknown, field: string): Date {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime()) || value.getUTCFullYear() < 1 || value.getUTCFullYear() > 9999) invalid(field)
  return new Date(value.getTime())
}
/** Null and nothing are the first page. */
export function cursor(value: string | null | undefined): { createdAt: Date; id: string } | undefined {
  return value === undefined || value === null ? undefined : readCursor(value) ?? invalid('cursor')
}
export function isoDate(value: unknown): string {
  const result = text(value, 'payment.date', 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result)) invalid('payment.date')
  const day = date(new Date(result + 'T00:00:00Z'), 'payment.date')
  if (day.toISOString().slice(0, 10) !== result) invalid('payment.date')
  return result
}
function customer(value: CustomerParty): CustomerParty {
  object(value, 'customer')
  const result: CustomerParty = { name: text(value.name, 'customer.name', 300) }
  if (value.email !== undefined) {
    result.email = text(value.email, 'customer.email', 320)
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result.email)) invalid('customer.email')
  }
  if (value.taxId !== undefined) result.taxId = text(value.taxId, 'customer.taxId', 100)
  return result
}
function line(value: DocumentLineItem): DocumentLineItem {
  object(value, 'line')
  if (!['inclusive', 'exempt', 'zero_rated'].includes(value.taxTreatment)) invalid('line.taxTreatment')
  const result: DocumentLineItem = { description: text(value.description, 'line.description', 2000),
    qty: integer(value.qty, 'line.quantity'), unitAmountMinor: amount(value.unitAmountMinor, 'line.unitAmountMinor'),
    taxTreatment: value.taxTreatment, vatRateBasisPoints: integer(value.vatRateBasisPoints, 'line.vatRateBasisPoints', 1000000, 0) }
  amount(result.unitAmountMinor * BigInt(result.qty), 'line.total')
  if (result.taxTreatment !== 'inclusive' && result.vatRateBasisPoints !== 0) invalid('line.vatRateBasisPoints')
  return result
}
function payment(value: DocumentPayment): DocumentPayment {
  object(value, 'payment')
  if (!['cash', 'bank_transfer', 'credit_card', 'cheque', 'app', 'other'].includes(value.method)) invalid('payment.method')
  const result: DocumentPayment = { method: value.method, amountMinor: amount(value.amountMinor, 'payment.amountMinor', true),
    currency: currency(value.currency), date: isoDate(value.date) }
  for (const key of ['reference', 'bankName', 'bankBranch', 'bankAccount'] as const) {
    if (value[key] !== undefined) result[key] = text(value[key], `payment.${key}`, 200)
  }
  if (result.method !== 'bank_transfer' && (result.bankName !== undefined || result.bankBranch !== undefined || result.bankAccount !== undefined)) invalid('payment.bank')
  return result
}
export function document(value: PrepareInvoiceDocumentInput['document']): PrepareInvoiceDocumentInput['document'] {
  object(value, 'document')
  if (!['invoice', 'receipt', 'invoice_receipt', 'credit_note'].includes(value.docType)) invalid('document.docType')
  if (!Array.isArray(value.lineItems) || !value.lineItems.length || value.lineItems.length > 128) invalid('document.lineItems')
  if (value.payments !== undefined && (!Array.isArray(value.payments) || value.payments.length > 128)) invalid('document.payments')
  const result: PrepareInvoiceDocumentInput['document'] = { customer: customer(value.customer),
    lineItems: Array.from(value.lineItems, line), currency: currency(value.currency), docType: value.docType,
    lang: text(value.lang, 'document.lang', 35), payments: value.payments === undefined ? [] : Array.from(value.payments, payment) }
  if (!/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(result.lang)) invalid('document.lang')
  const error = validatePaymentEvidence({ ...result, idempotencyKey: 'validated-bound-document' })
  if (error !== null) invalid('document.payments')
  return result
}
export function input(value: PrepareInvoiceDocumentInput): PrepareInvoiceDocumentInput {
  object(value, 'input')
  const result = { issuerId: uuid(value.issuerId, 'issuerId'), sourceType: id(value.sourceType, 'sourceType'), sourceId: id(value.sourceId, 'sourceId'),
    originalDocumentId: value.originalDocumentId === null ? null : uuid(value.originalDocumentId, 'originalDocumentId'),
    expectedTotalMinor: amount(value.expectedTotalMinor, 'expectedTotalMinor'), document: document(value.document) }
  if ((result.document.docType === 'credit_note') !== (result.originalDocumentId !== null)) invalid('originalDocumentId')
  if (result.document.lineItems.reduce((sum, item) => sum + item.unitAmountMinor * BigInt(item.qty), 0n) !== result.expectedTotalMinor) invalid('expectedTotalMinor')
  if (encoder.encode(serialize(result)).byteLength > 262144) invalid('document.size')
  return result
}
export function lineTax(value: DocumentLineItem): bigint {
  return value.taxTreatment === 'inclusive' ? extractVat(value.unitAmountMinor, fromBasisPoints(value.vatRateBasisPoints)).vat : 0n
}
export function result(value: unknown): InvoiceDocumentResult {
  object(value, 'result')
  const documentId = text(value.documentId, 'result.documentId', 300), documentNumber = text(value.documentNumber, 'result.documentNumber', 200)
  const documentUrl = text(value.documentUrl, 'result.documentUrl', 4096)
  let url: URL
  try { url = new URL(documentUrl) } catch { return invalid('result.documentUrl') }
  if (url.protocol !== 'https:' || url.username || url.password) invalid('result.documentUrl')
  return { documentId, documentNumber, documentUrl }
}
export function serialize(value: unknown): string {
  const result = JSON.stringify(value, (_key, item: unknown) => typeof item === 'bigint' ? item.toString() : item)
  if (typeof result !== 'string') throw new InvoiceDocumentError('INVOICE_DOCUMENT_INVALID_INPUT', 'snapshot')
  return result
}
export async function hash(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(serialize(value)))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}
/** What was asked for. Invoices from earlier have the word quantity in this hash, so it stays in it. */
export function requestHash(ownerRef: string, value: PrepareInvoiceDocumentInput): Promise<string> {
  const lineItems = value.document.lineItems.map(line => ({ description: line.description, quantity: line.qty, unitAmountMinor: line.unitAmountMinor,
    taxTreatment: line.taxTreatment, vatRateBasisPoints: line.vatRateBasisPoints }))
  return hash({ ownerRef, input: { ...value, document: { ...value.document, lineItems } } })
}
export function providerSpec(value: PrepareInvoiceDocumentInput, idempotencyKey: string): DocumentSpec { return { ...value.document, idempotencyKey } }
