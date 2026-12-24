import { isInvoiceError, type InvoiceError } from '../errors.js'
import { assertSafeMinorUnits } from '../payment-evidence.js'
import type { DocumentSpec, InvoiceDocumentResult } from '../types.js'
import type {
  MorningClientOptions,
  MorningCredentials,
  MorningDocumentResponse,
  MorningTokenResponse,
} from './types.js'

const DEFAULT_BASE_URL = 'https://api.greeninvoice.co.il/api/v1'
const DEFAULT_TOKEN_PATH = '/account/token'
const DEFAULT_DOCUMENT_PATH = '/documents'

export interface MorningClient {
  exchangeToken(credentials: MorningCredentials): Promise<string>
  createDocument(
    accessToken: string,
    spec: DocumentSpec,
  ): Promise<InvoiceDocumentResult>
}

export function createMorningClient(options: MorningClientOptions = {}): MorningClient {
  const fetchImpl = options.fetch ?? fetch
  const baseUrl = trimTrailingSlash(options.baseUrl ?? DEFAULT_BASE_URL)
  const tokenPath = ensureLeadingSlash(options.tokenPath ?? DEFAULT_TOKEN_PATH)
  const documentPath = ensureLeadingSlash(options.documentPath ?? DEFAULT_DOCUMENT_PATH)

  return {
    async exchangeToken(credentials: MorningCredentials): Promise<string> {
      try {
        // Morning answers itself. A redirect is an error, and the credentials and the document go nowhere else.
        const response = await fetchImpl(`${baseUrl}${tokenPath}`, {
          method: 'POST',
          redirect: 'manual',
          headers: jsonHeaders(),
          body: JSON.stringify({ id: credentials.apiUser, secret: credentials.apiPass }),
        })
        const payload = (await readJson(response)) as MorningTokenResponse | null

        if (!response.ok) {
          throw {
            code: 'CREDENTIAL_INVALID',
            issued: 'no',
            message: `Morning authentication failed: ${extractMessage(payload) ?? `HTTP ${response.status}`}`,
          } satisfies InvoiceError
        }

        const token = extractToken(payload)
        if (!token) {
          throw {
            code: 'CREDENTIAL_INVALID',
            issued: 'no',
            message: 'Morning authentication failed: missing bearer token',
          } satisfies InvoiceError
        }

        return token
      } catch (error) {
        throw toMorningNetworkError(error, 'Morning authentication failed', 'no')
      }
    },

    async createDocument(
      accessToken: string,
      spec: DocumentSpec,
    ): Promise<InvoiceDocumentResult> {
      validateMorningDocumentSpec(spec)
      try {
        const response = await fetchImpl(`${baseUrl}${documentPath}`, {
          method: 'POST',
          redirect: 'manual',
          headers: {
            ...jsonHeaders(),
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify(buildDocumentPayload(spec)),
        })
        const payload = (await readJson(response)) as MorningDocumentResponse | null

        if (!response.ok) {
          throw {
            code: response.status >= 500 ? 'PROVIDER_UNAVAILABLE' : 'PROVIDER_REJECTED',
            issued: response.status >= 400 && response.status < 500 ? 'no' : 'unknown',
            message: `Morning create-document failed: ${extractMessage(payload) ?? `HTTP ${response.status}`}`,
          } satisfies InvoiceError
        }

        return mapDocumentResult(payload)
      } catch (error) {
        throw toMorningNetworkError(error, 'Morning create-document failed', 'unknown')
      }
    },
  }
}

function buildDocumentPayload(spec: DocumentSpec): Record<string, unknown> {
  return {
    type: documentTypeCode(spec.docType),
    lang: spec.lang ?? 'en',
    remarks: spec.idempotencyKey,
    currency: spec.currency,
    vatType: documentVatType(spec),
    client: {
      name: spec.customer.name,
      ...(spec.customer.email ? { emails: [spec.customer.email] } : {}),
      ...(spec.customer.taxId ? { taxId: spec.customer.taxId } : {}),
      add: false,
    },
    income: spec.lineItems.map((item) => ({
      description: item.description,
      quantity: item.quantity,
      price: Number(formatMinorUnits(item.unitAmountMinor)),
      currency: spec.currency,
      vatType: incomeVatType(item.taxTreatment),
      vatRate: item.vatRateBasisPoints / 10_000,
    })),
    ...(spec.payments && spec.payments.length > 0
      ? { payment: spec.payments.map(buildPaymentRow) }
      : {}),
  }
}

// PAYMENT TYPE CODES (Morning / GreenInvoice API `payment[].type` enum):
// cash = 1, cheque = 2, credit_card = 3, bank_transfer (electronic fund transfer) = 4,
// PayPal = 5, payment app (Bit etc.) = 10, other = 11; also documented: unpaid = -1,
// deduction at source = 0.
// Source: the GreenInvoice/Morning API enum as mirrored in the open-source client
// `yanivps/green-invoice` (`green_invoice/models.py`: PaymentType, DocumentType,
// PaymentCardType, PaymentDealType, IDocumentPayment fields date,type,price,currency,
// currencyRate,bankName,bankBranch,bankAccount,chequeNum,accountId,transactionId,cardType,
// cardNum,dealType,numPayments,firstPayment), read 2026-09-04. Morning's own description,
// https://developers.morning.co/docs/openapi.bundled.json (PaymentGroup and DocumentType,
// read 2026-12-24), has the same codes, except that it does not mention -1. Document type
// codes there match the repo's existing 305/320/330/400 table
// (receipt = 400, tax invoice receipt = 320, receipt for donation = 405).
const PAYMENT_TYPE_CODES = {
  cash: 1,
  cheque: 2,
  credit_card: 3,
  bank_transfer: 4,
  app: 10,
  other: 11,
} as const

function buildPaymentRow(payment: NonNullable<DocumentSpec['payments']>[number]): Record<string, unknown> {
  const hasBankFields = Boolean(payment.bankName || payment.bankBranch || payment.bankAccount)
  return {
    type: PAYMENT_TYPE_CODES[payment.method],
    price: Number(formatMinorUnits(payment.amountMinor)),
    currency: payment.currency,
    date: payment.date,
    ...(payment.method === 'bank_transfer' && payment.bankName ? { bankName: payment.bankName } : {}),
    ...(payment.method === 'bank_transfer' && payment.bankBranch ? { bankBranch: payment.bankBranch } : {}),
    ...(payment.method === 'bank_transfer' && payment.bankAccount ? { bankAccount: payment.bankAccount } : {}),
    ...(payment.method === 'cheque' && payment.reference ? { chequeNum: payment.reference } : {}),
    ...((payment.method === 'credit_card' || payment.method === 'app' || payment.method === 'other' || (payment.method === 'bank_transfer' && !hasBankFields)) && payment.reference
      ? { transactionId: payment.reference }
      : {}),
  }
}

function documentTypeCode(type: DocumentSpec['docType']): number {
  return { invoice: 305, receipt: 400, invoice_receipt: 320, credit_note: 330 }[type]
}

/** ISO 4217 currencies without two decimals. Documents are sent in hundredths, so their amounts would be off by a factor. */
const OTHER_DECIMALS = new Set([
  'BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'UYI', 'VND', 'VUV', 'XAF', 'XOF', 'XPF',
  'BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND', 'CLF', 'UYW',
])

export function validateMorningDocumentSpec(spec: DocumentSpec): void {
  if (OTHER_DECIMALS.has(spec.currency.toUpperCase())) {
    throw { code: 'UNSUPPORTED', issued: 'no', message: `Morning documents do not support ${spec.currency}` } satisfies InvoiceError
  }
  for (const item of spec.lineItems) {
    assertSafeMinorUnits(item.unitAmountMinor)
    assertExactJsonMinorUnits(item.unitAmountMinor)
  }
  for (const payment of spec.payments ?? []) {
    assertSafeMinorUnits(payment.amountMinor, 'payments[].amountMinor')
    assertExactJsonMinorUnits(payment.amountMinor, 'payments[].amountMinor')
  }
}

function assertExactJsonMinorUnits(amountMinor: bigint, field = 'Morning document amount'): void {
  const decimal = formatMinorUnits(amountMinor)
  const canonical = decimal.replace(/0+$/, '').replace(/\.$/, '')
  if (JSON.stringify(Number(decimal)) !== canonical) {
    throw { code: 'PROVIDER_REJECTED', issued: 'no',
      message: `${field} cannot be represented as exact JSON minor units` } satisfies InvoiceError
  }
}

function documentVatType(spec: DocumentSpec): number {
  const exempt = spec.lineItems.filter((item) => item.taxTreatment === 'exempt' || item.taxTreatment === 'zero_rated').length
  if (exempt === spec.lineItems.length) return 1
  return exempt > 0 ? 2 : 0
}

function incomeVatType(treatment: DocumentSpec['lineItems'][number]['taxTreatment']): number {
  if (treatment === 'inclusive') return 1
  if (treatment === 'exempt' || treatment === 'zero_rated') return 2
  return 0
}

function mapDocumentResult(payload: MorningDocumentResponse | null): InvoiceDocumentResult {
  const documentId = toNonEmptyString(
    payload?.documentId ?? payload?.id ?? payload?.doc_id,
  )
  if (!documentId) {
    throw {
      code: 'PROVIDER_REJECTED',
      issued: 'unknown',
      message: 'Morning create-document failed: missing document id',
    } satisfies InvoiceError
  }

  const documentNumber =
    firstNonEmptyString(payload?.number, payload?.documentNumber, payload?.docNum, payload?.doc_number) ??
    documentId
  const responseUrl = payload?.url
  const urlObject =
    typeof responseUrl === 'object' && responseUrl !== null
      ? (responseUrl as { en?: unknown; origin?: unknown; he?: unknown })
      : null
  const documentUrl =
    firstNonEmptyString(
      payload?.documentUrl,
      urlObject?.en,
      urlObject?.origin,
      urlObject?.he,
      urlObject ? null : responseUrl,
    ) ?? ''

  return {
    documentId,
    documentNumber,
    documentUrl,
  }
}

function extractToken(payload: MorningTokenResponse | null): string | null {
  return (
    toNonEmptyString(payload?.access_token) ??
    toNonEmptyString(payload?.accessToken) ??
    toNonEmptyString(payload?.token) ??
    toNonEmptyString(payload?.data?.access_token) ??
    toNonEmptyString(payload?.data?.accessToken) ??
    toNonEmptyString(payload?.data?.token) ??
    null
  )
}

function extractMessage(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null) return null

  const candidate = payload as {
    message?: unknown
    error?: unknown
    reason?: unknown
  }

  return (
    toNonEmptyString(candidate.message) ??
    nestedMessage(candidate.error) ??
    toNonEmptyString(candidate.reason) ??
    null
  )
}

function nestedMessage(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (typeof value !== 'object' || value === null) return null

  const candidate = value as { message?: unknown }
  return toNonEmptyString(candidate.message) ?? null
}

async function readJson(response: Response): Promise<unknown | null> {
  const text = await response.text()
  if (text.length === 0) return null

  try {
    return JSON.parse(text) as unknown
  } catch {
    return { message: text }
  }
}

function toMorningNetworkError(
  error: unknown,
  prefix: string,
  issued: 'no' | 'unknown',
): InvoiceError {
  if (isInvoiceError(error)) return error
  if (error instanceof Error && error.message.length > 0) {
    return { code: 'PROVIDER_UNAVAILABLE', issued, message: `${prefix}: ${error.message}` }
  }
  return { code: 'PROVIDER_UNAVAILABLE', issued, message: `${prefix}: network unavailable` }
}

function formatMinorUnits(amountMinor: bigint): string {
  assertSafeMinorUnits(amountMinor)
  const negative = amountMinor < 0n
  const absolute = negative ? amountMinor * -1n : amountMinor
  const whole = absolute / 100n
  const fraction = absolute % 100n
  const formatted = `${whole}.${fraction.toString().padStart(2, '0')}`
  return negative ? `-${formatted}` : formatted
}

function firstNonEmptyString(...values: unknown[]): string | null {
  for (const value of values) {
    const candidate = toNonEmptyString(value)
    if (candidate !== null) return candidate
  }
  return null
}

function toNonEmptyString(value: unknown): string | null {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  return null
}

function trimTrailingSlash(value: string): string {
  return value.endsWith('/') ? value.slice(0, -1) : value
}

function ensureLeadingSlash(value: string): string {
  return value.startsWith('/') ? value : `/${value}`
}

function jsonHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  }
}
