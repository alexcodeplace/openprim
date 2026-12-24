import { OTHER_DECIMALS } from '../amount.js'
import { InvalidRequestError, type ChargeRequest, type RefundRequest } from '../index.js'

const MAX_DECIMAL_DIGITS = 21
/** `idempotencyKey` joins its parts with ":" and encodes the rest with "%". */
const CHARGE_KEY = /^[A-Za-z0-9._:%-]+$/
/** A subscription payment is booked under its subscription and month, so no charge may have such a key. */
const SUBSCRIPTION_KEY = /:\d{4}-\d{2}$/
/** The key is also the PayPal-Request-Id, and this is all that PayPal takes there. */
const MAX_CHARGE_KEY = 108
export type PaypalCreds = {
  clientId: string
  clientSecret: string
  webhookId: string
  /** Your merchant ID at PayPal. When it is set, `captureOrder` takes money only for orders that pay this account. */
  merchantId?: string
  /** PayPal's test site, with the keys of a sandbox app. No money moves there. */
  sandbox?: boolean
  /** Another address than PayPal's own, such as a stand-in for tests. When it is one of PayPal's, `sandbox` has to say the same or be left out. */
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

/** `madeElsewhere` is for a payment that wasn't made with this package, so PayPal has no charge key for it. */
export type PaypalRefundRequest = RefundRequest & { madeElsewhere?: boolean }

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

const PAYPAL_HOST = /^api(?:-m)?\.(sandbox\.)?paypal\.com$/

/** Refuses two settings of which one says test site and the other one live. */
export function getPaypalApiBaseUrl({ apiBaseUrl, sandbox }: PaypalCreds): string {
  const base = apiBaseUrl ?? (sandbox ? 'https://api-m.sandbox.paypal.com' : 'https://api-m.paypal.com')
  const own = PAYPAL_HOST.exec(URL.canParse(base) ? new URL(base).hostname : '')
  if (own && typeof sandbox === 'boolean' && sandbox !== (own[1] !== undefined)) {
    throw new InvalidRequestError(`PayPal got sandbox: ${sandbox} and the apiBaseUrl of its ${own[1] ? 'test' : 'live'} site. Leave one of them out`, { field: 'apiBaseUrl' })
  }
  return base
}

export function assertPositiveMinorUnits(amount: unknown, field: string): asserts amount is bigint {
  if (typeof amount !== 'bigint' || amount <= 0n) {
    throw new PaypalPayloadError(`PayPal ${field} must be a positive amount, such as 5000n`)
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

export function minorUnitsToDecimal(amount: bigint, currency: string): string {
  if (decimalPlaces(currency) === 0) return String(amount)
  if (OTHER_DECIMALS.has(currency.toUpperCase())) throw new PaypalPayloadError(`PayPal takes no payments in ${currency}`)
  if (WHOLE_AMOUNTS_ONLY.has(currency.toUpperCase())) {
    if (amount % 100n !== 0n) throw new PaypalPayloadError(`PayPal takes only whole ${currency} amounts`)
    return String(amount / 100n)
  }
  return `${amount / 100n}.${String(amount % 100n).padStart(2, '0')}`
}

/** Throws for a payment that PayPal can never take. */
export function checkPaypalAmount(amount: bigint, currency: string): void {
  assertPositiveMinorUnits(amount, 'charge amount')
  minorUnitsToDecimal(amount, currency)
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
 * `charge`, a hold and a saved payment method put the charge key into both names of an order, and PayPal keeps them on the payment. So
 * each name that PayPal gives has to be the charge key. A caller who only knows the payment names it twice, with its ID as the charge
 * key: `executeRefund` of `@openprim/commerce-orders` does that.
 */
export function assertPaymentOfCharge(capture: PaypalCapture, captureId: string, { chargeKey, madeElsewhere }: PaypalRefundRequest): void {
  if (chargeKey === captureId) return
  const names = [capture.custom_id, capture.invoice_id].filter((name) => name)
  if (names.some((name) => name !== chargeKey)) {
    throw new InvalidRequestError('providerChargeId is the payment of another charge', { field: 'providerChargeId' })
  }
  if (names.length === 0 && !madeElsewhere) {
    throw new InvalidRequestError('PayPal names no charge for this payment. Pass madeElsewhere: true when it was not made with this package', { field: 'madeElsewhere' })
  }
}

/** An ID that goes into an address of PayPal's API. Other characters could make it another address. */
export function pathId(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw new InvalidRequestError(`${field} is not a PayPal ID`, { field })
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

export function extractCaptureId({ providerChargeId }: RefundRequest): string {
  if (providerChargeId?.trim()) return providerChargeId
  throw new InvalidRequestError("a PayPal refund needs providerChargeId, PayPal's ID for the payment", { field: 'providerChargeId' })
}
