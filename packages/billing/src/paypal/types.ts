import { InvalidRequestError, type ChargeRequest, type RefundRequest } from '../index.js'
import type { CreateSubscriptionInput, Subscription } from '../subscriptions/index.js'

const MAX_DECIMAL_DIGITS = 21
/** `idempotencyKey` joins its parts with ":" and encodes the rest with "%". */
const CHARGE_KEY = /^[A-Za-z0-9._:%-]+$/
/** A subscription payment is booked under its subscription and month, so no charge may have such a key. */
const SUBSCRIPTION_KEY = /:\d{4}-\d{2}$/
/** The key is also the PayPal-Request-Id, and this is all that PayPal takes there. */
const MAX_CHARGE_KEY = 108
const PAYPAL_SUBSCRIPTION_STATUSES = new Set([
  'APPROVAL_PENDING',
  'APPROVED',
  'ACTIVE',
  'SUSPENDED',
  'CANCELLED',
  'EXPIRED',
])

export type PaypalCreds = {
  clientId: string
  clientSecret: string
  webhookId: string
  /** Your merchant ID at PayPal. When it is set, `captureOrder` takes money only for orders that pay this account. */
  merchantId?: string
  apiBaseUrl?: string
  fetch?: typeof fetch
}

export type PaypalChargeExtras = {
  /** Where PayPal sends the buyer after the approval. PayPal adds the order ID to it as `token`. */
  returnUrl: string
  /** Where PayPal sends a buyer who does not pay. */
  cancelUrl: string
}

export type PaypalChargeRequest = ChargeRequest & { paypal?: PaypalChargeExtras }

export type PaypalMoney = {
  currency_code?: string
  currency?: string
  value?: string
  total?: string
}

export type PaypalLink = {
  href?: string
  rel?: string
  method?: string
}

export type PaypalCaptureRecord = {
  id?: string
  status?: string
  amount?: PaypalMoney
}

export type PaypalAuthorization = {
  id?: string
  status?: string
  create_time?: string
  expiration_time?: string
}

export type PaypalOrder = {
  id?: string
  status?: string
  intent?: string
  links?: PaypalLink[]
  purchase_units?: Array<{
    reference_id?: string
    custom_id?: string
    amount?: PaypalMoney
    payee?: { merchant_id?: string }
    payments?: {
      authorizations?: PaypalAuthorization[]
      captures?: PaypalCaptureRecord[]
      refunds?: PaypalRefund[]
    }
  }>
}

export type PaypalCapture = {
  id?: string
  amount?: PaypalMoney
  custom_id?: string
  invoice_id?: string
  supplementary_data?: { related_ids?: { order_id?: string } }
}

export type PaypalRefund = {
  id?: string
  status?: string
  state?: string
  sale_id?: string
  /** The refund key, for refunds of captures that this package created. */
  custom_id?: string
  /** The key that `refundSale` was called with, for refunds of subscription payments. */
  invoice_number?: string
  amount?: PaypalMoney
}

/** A payment of a subscription, which PayPal calls a sale. */
export type PaypalSale = {
  id?: string
  state?: string
  amount?: PaypalMoney
  billing_agreement_id?: string
  create_time?: string
}

export type PaypalSubscriptionRecord = {
  id?: string
  status?: string
  plan_id?: string
  custom_id?: string
  start_time?: string
}

export type PaypalWebhookHeaders = {
  authAlgo: string
  certUrl: string
  signature: string
  transmissionId: string
  transmissionTime: string
}

export type PaypalWebhookEvent = {
  id?: string
  event_type?: string
  resource?: Record<string, unknown>
}

export class PaypalApiError extends Error {
  override readonly name = 'PaypalApiError'

  constructor(
    readonly path: string,
    readonly status: number,
    readonly body: unknown,
  ) {
    super(`PayPal ${path} failed with status ${status}`)
  }
}

export class PaypalPayloadError extends Error {
  override readonly name = 'PaypalPayloadError'

  constructor(message: string) {
    super(message)
  }
}

export function getPaypalFetch(creds: PaypalCreds): typeof fetch {
  // Workers' fetch throws when it is called as a method of another object, also when a host passes it in.
  const custom = creds.fetch
  return custom ? (input, init) => custom(input, init) : (input, init) => fetch(input, init)
}

export function getPaypalApiBaseUrl(creds: PaypalCreds): string {
  return creds.apiBaseUrl ?? 'https://api-m.paypal.com'
}

export function normalizeMinorUnits(value: bigint): number {
  const amount = Number(value)
  if (!Number.isSafeInteger(amount)) {
    throw new PaypalPayloadError(`PayPal amount exceeds Number safe integer range: ${value}`)
  }
  return amount
}

export function assertPositiveMinorUnits(amount: number, field: string): void {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new PaypalPayloadError(`PayPal ${field} must be a positive safe integer minor-unit amount`)
  }
}

/** Yen has no smaller unit. Every other currency PayPal settles has two decimals. */
function decimalPlaces(currency: string | null): number {
  return currency?.toUpperCase() === 'JPY' ? 0 : 2
}

/** PayPal refuses decimals for these, although the currencies have two. */
const WHOLE_AMOUNTS_ONLY = new Set(['HUF', 'TWD'])

export function decimalToMinorUnits(value: string, currency: string | null): bigint {
  const places = decimalPlaces(currency)
  const trimmed = value.trim()
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) {
    throw new PaypalPayloadError(`invalid PayPal decimal amount "${value}"`)
  }

  const negative = trimmed.startsWith('-')
  const unsigned = negative ? trimmed.slice(1) : trimmed
  const [wholePart = '', fractionPart = ''] = unsigned.split('.')
  const digitCount = wholePart.length + fractionPart.length
  if (digitCount > MAX_DECIMAL_DIGITS) {
    throw new PaypalPayloadError(`PayPal decimal amount has too many digits: ${value}`)
  }
  if (/[^0]/.test(fractionPart.slice(places))) {
    throw new PaypalPayloadError(`unsupported sub-minor-unit precision in "${value}"`)
  }

  const minorUnits = BigInt((wholePart || '0') + fractionPart.padEnd(places, '0').slice(0, places))
  return negative ? -minorUnits : minorUnits
}

export function minorUnitsToDecimal(amount: number, currency: string): string {
  if (!Number.isInteger(amount)) {
    throw new PaypalPayloadError(`PayPal amount must be integer minor units, got ${amount}`)
  }

  if (decimalPlaces(currency) === 0) return String(amount)

  const negative = amount < 0
  const absolute = Math.abs(amount)
  if (WHOLE_AMOUNTS_ONLY.has(currency.toUpperCase())) {
    if (absolute % 100 !== 0) throw new PaypalPayloadError(`PayPal takes only whole ${currency} amounts`)
    return String(amount / 100)
  }
  const whole = Math.trunc(absolute / 100)
  const fraction = absolute % 100
  const sign = negative ? '-' : ''
  return `${sign}${whole}.${String(fraction).padStart(2, '0')}`
}

export function parsePaypalMoney(money: PaypalMoney | undefined): {
  amountMinor: bigint
  currency: string | null
} {
  if (!money) {
    throw new PaypalPayloadError('missing PayPal money payload')
  }

  const rawValue = money.value ?? money.total
  if (typeof rawValue !== 'string') {
    throw new PaypalPayloadError('missing PayPal money value')
  }

  const currency =
    typeof money.currency_code === 'string'
      ? money.currency_code
      : typeof money.currency === 'string'
        ? money.currency
        : null

  return {
    amountMinor: decimalToMinorUnits(rawValue, currency),
    currency,
  }
}

export function parsePositivePaypalMoney(money: PaypalMoney | undefined): {
  amountMinor: bigint
  currency: string
} {
  const parsed = parsePaypalMoney(money)
  if (parsed.amountMinor <= 0n) {
    throw new PaypalPayloadError('PayPal amount must be positive minor units')
  }
  if (!parsed.currency) {
    throw new PaypalPayloadError('missing PayPal money currency')
  }
  return {
    amountMinor: parsed.amountMinor,
    currency: parsed.currency,
  }
}

export function mapSubscriptionRecord(record: PaypalSubscriptionRecord): Subscription {
  const id = requireString(record.id, 'subscription.id')
  const planId = requireString(record.plan_id, 'subscription.plan_id')
  const currentPeriod = resolveSubscriptionPeriod(record)
  const status = requireString(record.status, 'subscription.status')
  if (!PAYPAL_SUBSCRIPTION_STATUSES.has(status)) {
    throw new PaypalPayloadError(`unsupported PayPal subscription status "${status}"`)
  }

  return {
    id,
    status,
    currentPeriod,
    planId,
  }
}

export function buildSubscriptionCreateBody(input: CreateSubscriptionInput) {
  return {
    plan_id: input.planId,
    custom_id: input.currentPeriod,
  }
}

export function webAddress(value: unknown, field: string): string {
  if (typeof value === 'string' && URL.canParse(value) && /^https?:$/.test(new URL(value).protocol)) return value
  throw new InvalidRequestError(`PayPal charge requires ${field} to be a complete web address`, { field })
}

function buildPaymentSource(extras: Partial<PaypalChargeExtras>) {
  return {
    paypal: {
      experience_context: {
        return_url: webAddress(extras.returnUrl, 'paypal.returnUrl'),
        cancel_url: webAddress(extras.cancelUrl, 'paypal.cancelUrl'),
        // The approval is the last step: no other page asks the buyer to confirm the amount.
        user_action: 'PAY_NOW',
      },
    },
  }
}

export function buildOrderCreateBody(req: PaypalChargeRequest) {
  assertPositiveMinorUnits(req.amount, 'charge amount')
  if (!CHARGE_KEY.test(req.chargeKey) || SUBSCRIPTION_KEY.test(req.chargeKey)) {
    throw new PaypalPayloadError(
      'PayPal chargeKey must contain only letters, numbers, ".", "_", ":", "%", or "-", and must not end like a subscription month',
    )
  }
  if (req.chargeKey.length > MAX_CHARGE_KEY) {
    throw new PaypalPayloadError(`PayPal chargeKey must have at most ${MAX_CHARGE_KEY} characters, this one has ${req.chargeKey.length}`)
  }

  return {
    intent: 'CAPTURE',
    purchase_units: [
      {
        invoice_id: req.chargeKey,
        custom_id: req.chargeKey,
        amount: {
          currency_code: req.currency.toUpperCase(),
          value: minorUnitsToDecimal(req.amount, req.currency),
        },
      },
    ],
    ...(req.paypal ? { payment_source: buildPaymentSource(req.paypal) } : {}),
  }
}

export function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new PaypalPayloadError(`missing PayPal field "${field}"`)
  }
  return value
}

/**
 * `charge` puts its key into both names of an order, and PayPal keeps them on the payment. A payment that was made in another way,
 * or a caller who only knows the payment and passes its ID as the charge key, leaves nothing to compare.
 */
export function assertPaymentOfCharge(capture: PaypalCapture, captureId: string, chargeKey: string): void {
  const { custom_id: name, invoice_id: invoice } = capture
  if (name === undefined || name !== invoice || name === chargeKey || chargeKey === captureId) return
  throw new InvalidRequestError('providerChargeId is the payment of another charge', { field: 'providerChargeId' })
}

/** An ID that goes into an address of PayPal's API. Other characters could make it another address. */
export function pathId(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw new InvalidRequestError(`${field} is not a PayPal ID`, { field })
  }
  return value
}

export function resolveSubscriptionPeriod(record: {
  custom_id?: string
  start_time?: string
}): string {
  if (typeof record.custom_id === 'string' && record.custom_id.trim() !== '') {
    return validatePeriod(record.custom_id, 'subscription.custom_id')
  }

  const normalized = normalizePeriod(record.start_time)
  if (normalized) {
    return normalized
  }

  throw new PaypalPayloadError('missing PayPal subscription current period')
}

export function validatePeriod(value: string, field: string): string {
  if (!/^\d{4}-\d{2}$/.test(value)) {
    throw new PaypalPayloadError(`invalid PayPal ${field} period "${value}"`)
  }
  return value
}

export function normalizePeriod(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null
  if (/^\d{4}-\d{2}$/.test(value)) return value

  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null

  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  return `${year}-${month}`
}

/** PayPal says `payer-action` for an order with a return address, and `redirect` when a payment was declined. */
const APPROVAL_LINKS = new Set(['approve', 'payer-action', 'redirect'])

export function extractApproveUrl(order: PaypalOrder): string | null {
  for (const link of order.links ?? []) {
    if (APPROVAL_LINKS.has(link.rel ?? '') && typeof link.href === 'string' && link.href.trim() !== '') {
      return link.href
    }
  }
  return null
}

export function extractSettledCapture(order: PaypalOrder): {
  captureId: string
  amountMinor: bigint
  currency: string
} | null {
  const capture = order.purchase_units?.[0]?.payments?.captures?.[0]
  if (!capture || capture.status !== 'COMPLETED') return null

  const captureId = requireString(capture.id, 'order.purchase_units[0].payments.captures[0].id')
  const { amountMinor, currency } = parsePositivePaypalMoney(capture.amount)
  return { captureId, amountMinor, currency }
}

export function extractCaptureId(refund: RefundRequest): string {
  if (refund.providerChargeId?.trim()) {
    return refund.providerChargeId
  }
  if (refund.refundId.trim() !== '') {
    return refund.refundId
  }
  throw new PaypalPayloadError('PayPal refund requires a providerChargeId')
}
