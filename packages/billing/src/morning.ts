import { sha256 } from '@openprim/util/crypto'
import { assertAmount, OTHER_DECIMALS } from './amount.js'
import {
  InvalidAmountError,
  InvalidRequestError,
  UnsupportedOperation,
  WebhookVerificationError,
} from './errors.js'
import type {
  ChargeRequest,
  ChargeResult,
  PaymentProvider,
  ProviderEvent,
  ProviderFactory,
  RefundReconciliationRequest,
  RefundReconciliationResult,
  RefundRequest,
  RefundResult,
} from './index.js'

export const MORNING_PRODUCTION_BASE_URL = 'https://api.greeninvoice.co.il/api/v1'
export const MORNING_SANDBOX_BASE_URL = 'https://sandbox.d.greeninvoice.co.il/api/v1'

export type MorningCreds = {
  apiUser: string
  apiPass: string
  webhookSecret: string
  baseUrl?: string
  fetch?: typeof fetch
}

export type MorningChargeExtras = {
  description?: string
  documentType?: number
  vatType?: number
  lang?: 'en' | 'he'
  maxPayments?: number
  pluginId: string
  group?: string
  successUrl: string
  failureUrl: string
  notifyUrl: string
  client: {
    id?: string
    name: string
    emails: string[]
    taxId?: string
    address?: string
    city?: string
    zip?: string
    country?: string
    phone?: string
    mobile?: string
    add?: boolean
  }
}

export type MorningChargeRequest = ChargeRequest & { morning?: MorningChargeExtras }

type PaymentFormResponse = {
  success?: unknown
  errorCode?: unknown
  errorMessage?: unknown
  errorDescription?: unknown
  message?: unknown
  error?: unknown
  url?: unknown
}

const encoder = new TextEncoder()

function requireNonEmpty(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Morning credentials require non-empty ${field}`)
  }
  return value
}

function trimTrailingSlash(value: string): string {
  return value.endsWith('/') ? value.slice(0, -1) : value
}

/** Morning wants a number, such as 12.05. */
function minorToMajor(amount: bigint): number {
  assertAmount(amount, 'a charge')
  const major = `${amount / 100n}.${String(amount % 100n).padStart(2, '0')}`
  if (amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new InvalidAmountError('Morning takes no amount as large as this', { value: major, field: 'amount' })
  return Number(major)
}

/** Before anything is saved or sent. */
function checkAmount(amount: bigint, currency: string): void {
  minorToMajor(amount)
  const code = currency.toUpperCase()
  if (OTHER_DECIMALS.has(code)) throw new InvalidRequestError(`Morning charges do not support ${code}`, { field: 'currency' })
}

function requireChargeExtra<T>(value: T | null | undefined, field: string): T {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
    throw new InvalidRequestError(`Morning charge requires ${field}`, { field })
  }
  return value
}

function majorToMinor(value: unknown): bigint | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
  const raw = String(value)
  if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) return null
  const [whole, fraction = ''] = raw.split('.')
  const minor = BigInt(whole + (fraction + '00').slice(0, 2))
  return minor <= BigInt(Number.MAX_SAFE_INTEGER) ? minor : null
}

async function readJson(response: Response): Promise<unknown> {
  const body = await response.text()
  if (body === '') return null
  try {
    return JSON.parse(body) as unknown
  } catch {
    return null
  }
}

async function exchangeToken(
  baseUrl: string,
  apiUser: string,
  apiPass: string,
  fetchImpl: typeof fetch,
): Promise<string> {
  // Morning answers here itself. A redirect is an error, and the secret goes nowhere else.
  const response = await fetchImpl(`${baseUrl}/account/token`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ id: apiUser, secret: apiPass }),
  })
  const payload = (await readJson(response)) as Record<string, unknown> | null
  const data = payload?.data as Record<string, unknown> | undefined
  const token = payload?.access_token ?? payload?.accessToken ?? payload?.token ?? data?.access_token ?? data?.accessToken ?? data?.token
  if (!response.ok || typeof token !== 'string' || token.trim() === '') {
    throw new Error(`Morning authentication failed (HTTP ${response.status})`)
  }
  return token
}

function decodeHex(value: string): Uint8Array | null {
  if (!/^[0-9a-f]{64}$/i.test(value)) return null
  const bytes = new Uint8Array(32)
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16)
  }
  return bytes
}

async function verifySignature(raw: string, signature: string, secret: string): Promise<boolean> {
  const supplied = decodeHex(signature)
  if (!supplied) return false
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const expected = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(raw)))
  let difference = 0
  for (let index = 0; index < expected.length; index += 1) {
    difference |= expected[index]! ^ supplied[index]!
  }
  return difference === 0
}

function recoverChargeKey(payload: Record<string, unknown>): string | null {
  if (typeof payload.custom === 'string' && payload.custom.trim() !== '') return payload.custom
  if (typeof payload.custom === 'object' && payload.custom !== null) {
    const chargeKey = (payload.custom as Record<string, unknown>).chargeKey
    if (typeof chargeKey === 'string' && chargeKey.trim() !== '') return chargeKey
  }
  if (typeof payload.description === 'string') {
    const match = /^charge:([^\s]+)(?:\s|$)/.exec(payload.description)
    if (match?.[1]) return match[1]
  }
  return null
}

/**
 * Fields of Morning's messages about documents, expenses and sale pages. A document has a total, a currency and `custom` like a payment,
 * also a credit note, but the message about a payment has none of these.
 */
const NOT_A_PAYMENT = ['type', 'number', 'businessId', 'businessType', 'documentType'] as const

export const morning: ProviderFactory = (credentials: unknown): PaymentProvider => {
  const candidate = credentials as Partial<MorningCreds>
  const apiUser = requireNonEmpty(candidate?.apiUser, 'apiUser')
  const apiPass = requireNonEmpty(candidate?.apiPass, 'apiPass')
  const webhookSecret = requireNonEmpty(candidate?.webhookSecret, 'webhookSecret')
  const baseUrl = trimTrailingSlash(candidate.baseUrl ?? MORNING_PRODUCTION_BASE_URL)
  const fetchImpl = candidate.fetch ?? fetch

  return {
    provider: 'morning',
    emitsInvoiceOnCharge: true,
    checkAmount,

    async charge(request: ChargeRequest): Promise<ChargeResult> {
      const req = request as MorningChargeRequest
      const extras: Partial<MorningChargeExtras> = req.morning ?? {}
      checkAmount(req.amount, req.currency)
      const amount = minorToMajor(req.amount)
      const pluginId = requireChargeExtra(extras.pluginId, 'morning.pluginId')
      const client = requireChargeExtra(extras.client, 'morning.client')
      const successUrl = requireChargeExtra(extras.successUrl, 'morning.successUrl')
      const failureUrl = requireChargeExtra(extras.failureUrl, 'morning.failureUrl')
      const notifyUrl = requireChargeExtra(extras.notifyUrl, 'morning.notifyUrl')
      const currency = req.currency.toUpperCase()
      const accessToken = await exchangeToken(baseUrl, apiUser, apiPass, fetchImpl)
      const description = extras.description ?? `charge:${req.chargeKey}`
      const vatType = extras.vatType ?? 0
      const response = await fetchImpl(`${baseUrl}/payments/form`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          description,
          type: extras.documentType ?? 320,
          lang: extras.lang ?? 'en',
          currency,
          vatType,
          amount,
          maxPayments: extras.maxPayments ?? 1,
          pluginId,
          client,
          income: [{ description, quantity: 1, price: amount, currency, vatType }],
          successUrl,
          failureUrl,
          notifyUrl,
          custom: req.chargeKey,
          ...(extras.group ? { group: extras.group } : {}),
        }),
      })
      const payload = (await readJson(response)) as PaymentFormResponse | null
      if (!response.ok || payload?.success === false) {
        const nestedError =
          typeof payload?.error === 'object' && payload.error !== null
            ? (payload.error as { message?: unknown }).message
            : payload?.error
        const providerCode = payload?.errorCode
        const providerMessage = payload?.errorMessage ?? payload?.errorDescription ?? payload?.message ?? nestedError
        const details = [providerCode, providerMessage]
          .filter((value): value is string | number =>
            (typeof value === 'string' && value.trim() !== '') || typeof value === 'number')
          .map(String)
        const detail = details.length > 0 ? `: ${details.join(' - ')}` : ''
        throw new Error(`Morning payment form failed (HTTP ${response.status})${detail}`)
      }
      if (typeof payload?.url !== 'string' || payload.url.trim() === '') {
        throw new Error('Morning payment form response missing redirect URL')
      }
      return { kind: 'requires_redirect', chargeKey: req.chargeKey, redirectUrl: payload.url }
    },

    async refund(_req: RefundRequest): Promise<RefundResult> {
      throw new UnsupportedOperation('refund', 'morning')
    },

    async reconcileRefund(_req: RefundReconciliationRequest): Promise<RefundReconciliationResult> {
      throw new UnsupportedOperation('refund reconciliation', 'morning')
    },

    async parseWebhook(raw: string, headers: Headers): Promise<ProviderEvent> {
      const signature = headers.get('x-webhook-signature')
      if (!signature || !(await verifySignature(raw, signature, webhookSecret))) {
        throw new WebhookVerificationError('invalid Morning x-webhook-signature')
      }
      // The signature covers the body and not the headers. So the body says what an event is about, and names it: a payment by its ID,
      // and anything else by a hash, so that the same body counts once.
      const eventId = `body:${await sha256(raw)}`
      let payload: unknown
      try {
        payload = JSON.parse(raw) as unknown
      } catch {
        throw new WebhookVerificationError('invalid Morning webhook JSON')
      }
      if (headers.get('x-webhook-topic') !== 'payment/received') {
        return { eventId, kind: 'other', raw: payload }
      }
      if (typeof payload !== 'object' || payload === null) {
        return { eventId, kind: 'other', raw: payload }
      }
      const object = payload as Record<string, unknown>
      if (NOT_A_PAYMENT.some((field) => object[field] !== undefined)) return { eventId, kind: 'other', raw: payload }
      const chargeKey = recoverChargeKey(object)
      const amount = majorToMinor(object.total)
      const transactions = Array.isArray(object.transactions) ? object.transactions : []
      const firstTransaction = transactions[0] as Record<string, unknown> | undefined
      const currency = firstTransaction?.currency
      const providerRef = object.id
      if (!chargeKey || amount === null || typeof currency !== 'string' || OTHER_DECIMALS.has(currency.toUpperCase())
        || typeof providerRef !== 'string' || providerRef === '') {
        return { eventId, kind: 'other', raw: payload }
      }
      return {
        eventId: `payment:${providerRef}`,
        kind: 'settlement',
        chargeKey,
        providerRef,
        amount,
        currency: currency.toUpperCase(),
      }
    },
  }
}
