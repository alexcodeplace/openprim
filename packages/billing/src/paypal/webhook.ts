import { idempotencyKey, WebhookVerificationError, type ProviderEvent } from '../index.js'
import { INVOICE_NUMBER, type PaypalClient } from './client.js'
import {
  normalizeMinorUnits,
  normalizePeriod,
  parsePositivePaypalMoney,
  PaypalPayloadError,
  requireString,
  type PaypalMoney,
  type PaypalWebhookEvent,
  type PaypalWebhookHeaders,
} from './types.js'

const TEXT_ENCODER = new TextEncoder()

/**
 * Checks the signature, and looks up a payment of a subscription, or any refund, at PayPal. The message only says which one it is:
 * amount, currency and subscription come from PayPal's API. When PayPal can't be reached this throws, and PayPal sends the
 * message again. `PAYMENT.CAPTURE.REFUNDED` has PayPal's answer as the `resource` in `raw`. The `raw` of any other event is what
 * the message says, so look it up before you act on it.
 */
export async function parsePaypalWebhook(
  client: PaypalClient,
  webhookId: string,
  rawBody: string,
  headers: Headers,
): Promise<ProviderEvent> {
  const signatureHeaders = readWebhookHeaders(headers)
  await verifyWebhookSignature(client, webhookId, signatureHeaders, rawBody)

  let payload: PaypalWebhookEvent
  try {
    payload = JSON.parse(rawBody) as PaypalWebhookEvent
  } catch {
    throw new PaypalPayloadError('PayPal webhook payload is not valid JSON')
  }

  const message = { eventId: requireString(payload.id, 'webhook.id'), deliveryId: signatureHeaders.transmissionId }
  const eventType = requireString(payload.event_type, 'webhook.event_type')
  const resource = asRecord(payload.resource, 'webhook.resource')

  if (eventType === 'PAYMENT.SALE.COMPLETED') {
    const { id, state, amountMinor, currency, ...payment } = await readSale(client, requireString(resource.id, 'resource.id'), resource)
    if (TOOK_MONEY.has(state)) {
      return {
        ...message,
        kind: 'settlement',
        // PayPal's ID for the payment, because a subscription can be paid more than once a month.
        chargeKey: id,
        providerRef: id,
        amount: normalizeMinorUnits(amountMinor),
        currency,
        ...payment,
        amountMinor,
      }
    }
    if (state !== 'denied') throw new PaypalPayloadError(`PayPal has not completed payment ${id} yet`)
  }

  if (eventType === 'PAYMENT.SALE.REFUNDED') {
    const refundId = requireString(resource.id, 'resource.id')
    const refund = await client.getSaleRefund(refundId)
    if (refund.id !== refundId) throw new PaypalPayloadError(`PayPal returned another refund than ${refundId}`)
    const state = String(refund.state ?? refund.status).toLowerCase()
    if (state === 'completed') {
      const { id, subscriptionId, period } = await readSale(client, requireString(refund.sale_id, 'refund.sale_id'), resource)
      const { amountMinor, currency } = readRefundedMoney(refund.amount)
      const requestKey = refund.invoice_number
      return {
        ...message,
        kind: 'refund',
        refundKey: saleRefundKey(id, refundId),
        chargeKey: id,
        providerChargeId: id,
        providerRef: refundId,
        amount: normalizeMinorUnits(amountMinor),
        currency,
        ...(requestKey && INVOICE_NUMBER.test(requestKey) ? { requestKey } : {}),
        subscriptionId,
        period,
      }
    }
    if (state !== 'failed' && state !== 'cancelled') throw new PaypalPayloadError(`PayPal has not completed refund ${refundId} yet`)
  }

  if (eventType === 'PAYMENT.CAPTURE.REFUNDED') {
    const refundId = requireString(resource.id, 'resource.id')
    const refund = await client.getRefund(refundId)
    if (refund.id !== refundId) throw new PaypalPayloadError(`PayPal returned another refund than ${refundId}`)
    return { ...message, kind: 'other', raw: { ...payload, resource: refund } }
  }

  // Captures come here too: `captureOrder` reads the order, and compares amount and currency before anything is booked.
  return {
    ...message,
    kind: 'other',
    raw: payload,
  }
}

/** The payment happened, even if some or all of it went back since. The refund is an event of its own. */
const TOOK_MONEY = new Set(['completed', 'partially_refunded', 'refunded'])

/** The key to book a refund of a subscription payment under. The answer to the refund and the message about it give the same one. */
export const saleRefundKey = (saleId: string, refundId: string): string => idempotencyKey(['refund', saleId, refundId])

type Sale = { id: string; state: string; amountMinor: bigint; currency: string; subscriptionId?: string; period?: string; paidAt?: string }

async function readSale(client: PaypalClient, id: string, message: Record<string, unknown>): Promise<Sale> {
  const sale = await client.getSale(id)
  if (sale.id !== id) throw new PaypalPayloadError(`PayPal returned another payment than ${id}`)
  const named = readFirstString(message, 'billing_agreement_id', 'subscription_id', 'agreement_id')
  const subscriptionId = readFirstString(sale, 'billing_agreement_id')
    ?? (named && await isPaymentOf(client, named, id, sale.create_time) ? named : undefined)
  if (named && named !== subscriptionId) throw new PaypalPayloadError(`PayPal payment ${id} is not for the subscription in the message`)
  const period = normalizePeriod(sale.create_time)
  return {
    id,
    state: String(sale.state).toLowerCase(),
    ...parsePositivePaypalMoney(sale.amount),
    subscriptionId,
    ...(period ? { period, paidAt: new Date(sale.create_time!).toISOString() } : {}),
  }
}

const DAY_MS = 24 * 60 * 60_000

/** PayPal can leave the subscription out when it describes a payment. Then the list of the subscription's payments says whether it's one. */
async function isPaymentOf(client: PaypalClient, subscriptionId: string, id: string, createTime: string | undefined): Promise<boolean> {
  const paidAt = Date.parse(createTime ?? '')
  if (Number.isNaN(paidAt)) return false
  const payments = await client.listSubscriptionTransactions({
    subscriptionId,
    startAt: new Date(paidAt - DAY_MS).toISOString(),
    endAt: new Date(Math.min(paidAt + DAY_MS, Date.now())).toISOString(),
  })
  return payments.some((payment) => payment.id === id)
}

/** PayPal writes the amount of a refund with a minus in some answers, and without one in others. */
export function readRefundedMoney(money: PaypalMoney | undefined): { amountMinor: bigint; currency: string } {
  const value = money?.total ?? money?.value
  return parsePositivePaypalMoney(money && { ...money, value: typeof value === 'string' ? value.trim().replace(/^-/, '') : undefined })
}

/** The events that say how the payment of an order went. A refund or a reversal is not one of them. */
const CAPTURE_EVENTS = new Set([
  'PAYMENT.CAPTURE.COMPLETED',
  'PAYMENT.CAPTURE.PENDING',
  'PAYMENT.CAPTURE.DENIED',
  'PAYMENT.CAPTURE.DECLINED',
])

/**
 * The PayPal order an event is about, or null. It is the `providerRef` you saved from `charge`: find your order by it and
 * call `captureOrder`. Works for CHECKOUT.ORDER.APPROVED, CHECKOUT.PAYMENT-APPROVAL.REVERSED and PAYMENT.CAPTURE.COMPLETED,
 * PENDING, DENIED and DECLINED.
 */
export function paypalOrderId(event: ProviderEvent): string | null {
  if (event.kind !== 'other') return null
  const { event_type: type, resource } = (event.raw ?? {}) as PaypalWebhookEvent
  if (!resource) return null
  if (type === 'CHECKOUT.ORDER.APPROVED') return readFirstString(resource, 'id')
  if (type === 'CHECKOUT.PAYMENT-APPROVAL.REVERSED') return readFirstString(resource, 'order_id')
  if (!type || !CAPTURE_EVENTS.has(type)) return null
  const { related_ids: related } = (resource.supplementary_data ?? {}) as { related_ids?: Record<string, unknown> }
  return related ? readFirstString(related, 'order_id') : null
}

/** The payment that a `PAYMENT.CAPTURE.REFUNDED` or `PAYMENT.CAPTURE.REVERSED` event sent money back from, or null. */
export function paypalCaptureId(event: ProviderEvent): string | null {
  if (event.kind !== 'other') return null
  const { event_type: type, resource } = (event.raw ?? {}) as PaypalWebhookEvent
  if (type !== 'PAYMENT.CAPTURE.REFUNDED' && type !== 'PAYMENT.CAPTURE.REVERSED') return null
  const links = Array.isArray(resource?.links) ? resource.links as Array<{ href?: unknown } | null> : []
  for (const link of links) {
    const [, id] = /\/v2\/payments\/captures\/([A-Za-z0-9]+)$/.exec(String(link?.href)) ?? []
    if (id) return id
  }
  return null
}

function readWebhookHeaders(headers: Headers): PaypalWebhookHeaders {
  return {
    authAlgo: requireHeader(
      headers,
      'paypal-auth-algo',
      'paypal-auth-algo',
      'paypal-auth_algo',
    ),
    certUrl: requireHeader(headers, 'paypal-cert-url', 'paypal-cert_url'),
    signature: requireHeader(
      headers,
      'paypal-transmission-sig',
      'paypal-transmission_sig',
    ),
    transmissionId: requireHeader(
      headers,
      'paypal-transmission-id',
      'paypal-transmission_id',
    ),
    transmissionTime: requireHeader(
      headers,
      'paypal-transmission-time',
      'paypal-transmission_time',
    ),
  }
}

async function verifyWebhookSignature(
  client: PaypalClient,
  webhookId: string,
  headers: PaypalWebhookHeaders,
  rawBody: string,
): Promise<void> {
  assertRecent(headers.transmissionTime)
  assertTrustedCertUrl(headers.certUrl)

  const pem = await client.fetchCertificate(headers.certUrl)
  const spki = pemToSpki(pem)
  const algorithm = resolveVerifyAlgorithm(headers.authAlgo)
  const key = await crypto.subtle.importKey('spki', spki, algorithm, false, ['verify'])

  const signedMessage = `${headers.transmissionId}|${headers.transmissionTime}|${webhookId}|${crc32(
    rawBody,
  )}`
  const signature = decodeBase64(headers.signature)
  const isValid = await crypto.subtle.verify(
    algorithm,
    key,
    copyBytes(signature),
    copyBytes(TEXT_ENCODER.encode(signedMessage)),
  )

  if (!isValid) {
    throw new WebhookVerificationError('PayPal webhook signature verification failed')
  }
}

function requireHeader(headers: Headers, ...names: string[]): string {
  for (const name of names) {
    const value = headers.get(name)
    if (typeof value === 'string' && value.trim() !== '') {
      return value
    }
  }
  throw new WebhookVerificationError(`missing PayPal webhook header: ${names[0]}`)
}

function resolveVerifyAlgorithm(name: string): RsaHashedImportParams {
  if (name === 'SHA256withRSA' || name === 'RSASSA-PKCS1-v1_5') {
    return {
      name: 'RSASSA-PKCS1-v1_5',
      hash: 'SHA-256',
    }
  }
  throw new WebhookVerificationError(`unsupported PayPal webhook algorithm: ${name}`)
}

/** PayPal repeats a message for three days. */
const MAX_AGE_MS = 4 * DAY_MS
/** For servers whose clock is slow. */
const MAX_AHEAD_MS = 60 * 60_000

function assertRecent(time: string): void {
  const age = Date.now() - Date.parse(time)
  if (!(age <= MAX_AGE_MS && age >= -MAX_AHEAD_MS)) {
    throw new WebhookVerificationError('PayPal webhook is too old, or its time is wrong')
  }
}

/** Where PayPal's API, live and sandbox, has the certificates: a plain file name and nothing after it. */
const CERTIFICATE_URL = /^https:\/\/api(?:-m)?\.(?:sandbox\.)?paypal\.com\/v1\/notifications\/certs\/[\w-]+(?:\.[\w-]+)*$/

function assertTrustedCertUrl(value: string): void {
  if (!CERTIFICATE_URL.test(value)) throw new WebhookVerificationError(`untrusted PayPal cert url: ${value}`)
}

function pemToSpki(pem: string): ArrayBuffer {
  const trimmed = pem.trim()
  if (trimmed.includes('BEGIN PUBLIC KEY')) {
    return copyArrayBuffer(decodePemBlock(trimmed, 'PUBLIC KEY'))
  }
  if (trimmed.includes('BEGIN CERTIFICATE')) {
    return copyArrayBuffer(extractSpkiFromCertificate(decodePemBlock(trimmed, 'CERTIFICATE')))
  }
  throw new WebhookVerificationError('unsupported PayPal certificate PEM block')
}

function decodePemBlock(pem: string, label: string): Uint8Array {
  const begin = `-----BEGIN ${label}-----`
  const end = `-----END ${label}-----`
  const withoutMarkers = pem.replace(begin, '').replace(end, '').replace(/\s+/g, '')
  return decodeBase64(withoutMarkers)
}

function decodeBase64(value: string): Uint8Array {
  const decoded = atob(value)
  const bytes = new Uint8Array(decoded.length)
  for (let index = 0; index < decoded.length; index += 1) {
    bytes[index] = decoded.charCodeAt(index)
  }
  return bytes
}

function copyBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength) as Uint8Array<ArrayBuffer>
  copy.set(bytes)
  return copy
}

function copyArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return copyBytes(bytes).buffer as ArrayBuffer
}

function extractSpkiFromCertificate(certificateDer: Uint8Array): Uint8Array {
  const certificate = readDerElement(certificateDer, 0)
  const certificateBody = certificateDer.subarray(certificate.valueOffset, certificate.endOffset)
  let cursor = 0
  const tbsCertificate = readDerElement(certificateBody, cursor)
  const tbsValue = certificateBody.subarray(tbsCertificate.valueOffset, tbsCertificate.endOffset)
  cursor = 0

  let element = readDerElement(tbsValue, cursor)
  if (element.tag === 0xa0) {
    cursor = element.nextOffset
    element = readDerElement(tbsValue, cursor)
  }

  cursor = element.nextOffset
  element = readDerElement(tbsValue, cursor)
  cursor = element.nextOffset
  element = readDerElement(tbsValue, cursor)
  cursor = element.nextOffset
  element = readDerElement(tbsValue, cursor)
  cursor = element.nextOffset
  element = readDerElement(tbsValue, cursor)
  cursor = element.nextOffset
  element = readDerElement(tbsValue, cursor)

  return tbsValue.subarray(element.startOffset, element.nextOffset)
}

type DerElement = {
  tag: number
  startOffset: number
  valueOffset: number
  endOffset: number
  nextOffset: number
}

function readDerElement(bytes: Uint8Array, offset: number): DerElement {
  const tag = bytes[offset]
  if (tag === undefined) {
    throw new WebhookVerificationError('unexpected end of DER payload')
  }

  const lengthByte = bytes[offset + 1]
  if (lengthByte === undefined) {
    throw new WebhookVerificationError('missing DER length')
  }

  let length = 0
  let valueOffset = offset + 2
  if ((lengthByte & 0x80) === 0) {
    length = lengthByte
  } else {
    const lengthBytes = lengthByte & 0x7f
    if (lengthBytes === 0 || lengthBytes > 4) {
      throw new WebhookVerificationError('unsupported DER length encoding')
    }
    valueOffset = offset + 2 + lengthBytes
    for (let index = 0; index < lengthBytes; index += 1) {
      const value = bytes[offset + 2 + index]
      if (value === undefined) {
        throw new WebhookVerificationError('truncated DER length')
      }
      length = (length << 8) | value
    }
  }

  const endOffset = valueOffset + length
  if (endOffset > bytes.length) {
    throw new WebhookVerificationError('truncated DER element')
  }

  return {
    tag,
    startOffset: offset,
    valueOffset,
    endOffset,
    nextOffset: endOffset,
  }
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, byte) => {
  let crc = byte
  for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  return crc
})

function crc32(value: string): number {
  let crc = 0xffffffff
  for (const byte of TEXT_ENCODER.encode(value)) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff]!
  return (crc ^ 0xffffffff) >>> 0
}

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object') {
    throw new PaypalPayloadError(`missing PayPal object "${field}"`)
  }
  return value as Record<string, unknown>
}

function readFirstString(record: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim() !== '') {
      return value
    }
  }
  return null
}
