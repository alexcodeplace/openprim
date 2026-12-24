import { ChargeFailedError, InvalidRequestError, type ChargeRequest, type ChargeResult, type ProviderEvent } from '../index.js'
import type { PaypalClient } from './client.js'
import {
  assertPositiveMinorUnits,
  extractApproveUrl,
  normalizeMinorUnits,
  parsePositivePaypalMoney,
  PaypalApiError,
  type PaypalCaptureRecord,
  type PaypalOrder,
  PaypalPayloadError,
  type PaypalRefund,
  type PaypalWebhookEvent,
} from './types.js'

/** The charge to collect: what you passed to `charge`, and the order ID you saved from its `providerRef`. */
export type PaypalCaptureRequest = Pick<ChargeRequest, 'chargeKey' | 'amount' | 'currency'> & { providerRef: string }

/** A refund that PayPal lists for an order, also one that was made at PayPal's own site. */
export type PaypalListedRefund = {
  id: string
  /** The money went back when this is `COMPLETED`. */
  status: string
  amount: number
  currency: string
  /** What `paypalRefundReference` gives for the `refundKey` of a refund you made with this adapter. */
  reference?: string
}

export type PaypalCaptureResult =
  | (Extract<ChargeResult, { kind: 'settled' }> & {
      /** The part of `amount` that was refunded since. It is an entry of its own in the books. */
      refundedAmount?: number
      /** Set when PayPal lists refunds for the order. */
      refunds?: PaypalListedRefund[]
    })
  | Extract<ChargeResult, { kind: 'requires_client_action' }>
  /** The buyer paid and got all of it back. The order is not paid. */
  | { kind: 'refunded'; chargeKey: string; providerRef: string; amount: number; currency: string; refunds?: PaypalListedRefund[] }
  /** PayPal holds the payment, or its answer was lost. Ask again later with the same request. */
  | { kind: 'pending'; chargeKey: string; providerRef: string }

export const ORDER_ID = /^[A-Z0-9]{1,36}$/
export const TOOK_MONEY = new Set(['COMPLETED', 'PARTIALLY_REFUNDED', 'REFUNDED'])
export const TOOK_NOTHING = new Set(['DECLINED', 'DENIED', 'FAILED'])
/** The buyer can still pay this order, after another visit to PayPal. */
export const BUYER_MUST_ACT = new Set([
  'ORDER_NOT_APPROVED',
  'PAYER_ACTION_REQUIRED',
  'INSTRUMENT_DECLINED',
  'REDIRECT_PAYER_FOR_ALTERNATE_FUNDING',
])
/** PayPal takes no money for this order any more. An issue that is not listed stays a PaypalApiError. */
export const CANNOT_BE_PAID = new Set([
  'COMPLIANCE_VIOLATION',
  'DOMESTIC_TRANSACTION_REQUIRED',
  'MAX_NUMBER_OF_PAYMENT_ATTEMPTS_EXCEEDED',
  'ORDER_EXPIRED',
  'PAYEE_BLOCKED_TRANSACTION',
  'PAYER_ACCOUNT_LOCKED_OR_CLOSED',
  'PAYER_ACCOUNT_RESTRICTED',
  'PAYER_CANNOT_PAY',
  'PAYMENT_DENIED',
  'TRANSACTION_BLOCKED_BY_PAYEE',
  'TRANSACTION_LIMIT_EXCEEDED',
  'TRANSACTION_RECEIVING_LIMIT_EXCEEDED',
  'TRANSACTION_REFUSED',
])

/** What PayPal has taken for an order, or null when it has taken nothing so far. */
export type PaypalCaptureReading = Exclude<PaypalCaptureResult, { kind: 'requires_client_action' }> | null

type Reading = { asked: PaypalCaptureRequest; order: PaypalOrder; total: Money; known: PaypalCaptureReading }

/** Reads the order, compares key and payee, and tells what was taken. */
async function readOrder(client: PaypalClient, request: PaypalCaptureRequest, merchantId?: string): Promise<Reading> {
  const asked = {
    chargeKey: request.chargeKey,
    providerRef: request.providerRef,
    amount: request.amount,
    currency: request.currency.toUpperCase(),
  }
  assertPositiveMinorUnits(asked.amount, 'capture amount')
  if (!ORDER_ID.test(asked.providerRef)) {
    throw new InvalidRequestError('providerRef must be a PayPal order ID', { field: 'providerRef' })
  }

  const order = await client.getOrder(asked.providerRef).catch((error: unknown) => {
    // PayPal forgets an order that was not paid in time.
    if (issuesOf(error).includes('INVALID_RESOURCE_ID')) throw failed(asked, 'INVALID_RESOURCE_ID')
    throw error
  })
  const total = orderTotal(order, asked, merchantId)
  // A completed order without a capture shows it later.
  const known = readCaptures(order, asked) ?? (order.status === 'COMPLETED' ? pending(asked) : null)
  if (!known && order.status === 'VOIDED') throw failed(asked, order.status)
  return { asked, order, total, known }
}

export async function readCapturedOrder(client: PaypalClient, request: PaypalCaptureRequest, merchantId?: string): Promise<PaypalCaptureReading> {
  return (await readOrder(client, request, merchantId)).known
}

export async function captureApprovedOrder(client: PaypalClient, request: PaypalCaptureRequest, merchantId?: string): Promise<PaypalCaptureResult> {
  // Read first: compare amount and currency before the money moves.
  const { asked, order, total, known } = await readOrder(client, request, merchantId)
  if (known) return known
  if (!isAsked(total, asked)) throw failed(asked, 'AMOUNT_MISMATCH')
  if (order.status !== 'APPROVED') {
    const approvalUrl = extractApproveUrl(order)
    if (!approvalUrl) throw new PaypalPayloadError(`PayPal order ${asked.providerRef} is not approved and has no approval link`)
    return askBuyer(asked, approvalUrl)
  }

  let captured: PaypalOrder | null
  try {
    captured = await client.captureOrder(asked.providerRef)
  } catch (error) {
    const issues = issuesOf(error)
    if (issues.some((issue) => BUYER_MUST_ACT.has(issue))) {
      const approvalUrl = extractApproveUrl((error as PaypalApiError).body as PaypalOrder)
      if (approvalUrl) return askBuyer(asked, approvalUrl)
    }
    const final = issues.find((issue) => CANNOT_BE_PAID.has(issue))
    if (final) throw failed(asked, final)
    if (isRefusal(error) && !issues.includes('ORDER_ALREADY_CAPTURED')) throw error
    // The money may have moved, so only the order can tell.
    return readAgain(client, asked)
  }
  return readCaptures(captured, asked) ?? readAgain(client, asked)
}

async function readAgain(client: PaypalClient, asked: PaypalCaptureRequest): Promise<Exclude<PaypalCaptureReading, null>> {
  let order: PaypalOrder
  try {
    order = await client.getOrder(asked.providerRef)
  } catch {
    return pending(asked)
  }
  return readCaptures(order, asked) ?? pending(asked)
}

type Money = { amountMinor: bigint; currency: string }

/** `charge` puts one purchase unit in an order and names it after the charge. Returns what that unit costs. */
export function orderTotal(order: PaypalOrder, asked: Pick<PaypalCaptureRequest, 'chargeKey' | 'providerRef'>, merchantId: string | undefined): Money {
  const [unit, ...others] = order.purchase_units ?? []
  if (order.id !== asked.providerRef || !unit || others.length > 0 || unit.custom_id !== asked.chargeKey) {
    throw new PaypalPayloadError(`PayPal order ${asked.providerRef} was not made for charge "${asked.chargeKey}"`)
  }
  if (merchantId !== undefined && unit.payee?.merchant_id !== merchantId) {
    throw new PaypalPayloadError(`PayPal order ${asked.providerRef} does not name ${merchantId} as its payee`)
  }
  return parsePositivePaypalMoney(unit.amount)
}

function isAsked({ amountMinor, currency }: Money, asked: PaypalCaptureRequest): boolean {
  return amountMinor === BigInt(asked.amount) && currency === asked.currency
}

/** What the captures of the order say, or null when it has none. */
function readCaptures(order: PaypalOrder | null, asked: PaypalCaptureRequest): PaypalCaptureReading {
  const payments = (order?.purchase_units ?? []).map((unit) => unit.payments)
  const captures = payments.flatMap((payment) => payment?.captures ?? [])
  const paid = captures.find((capture) => TOOK_MONEY.has(capture.status ?? ''))
  if (paid) return settle(paid, payments.flatMap((payment) => payment?.refunds ?? []), asked)
  const [first] = captures
  if (!first) return null
  if (captures.every((capture) => TOOK_NOTHING.has(capture.status ?? ''))) {
    throw failed(asked, first.status ?? '', first.id)
  }
  // PENDING, or a status added later: the money may still come.
  return pending(asked)
}

function settle(capture: PaypalCaptureRecord, refunds: PaypalRefund[], asked: PaypalCaptureRequest): Exclude<PaypalCaptureReading, null> {
  const { chargeKey, amount, currency } = asked
  const captureId = capture.id?.trim()
  if (!captureId || !capture.amount) return pending(asked)
  const taken = parsePositivePaypalMoney(capture.amount)
  const listed = refunds.flatMap(listRefund)
  const seen = listed.length > 0 ? { refunds: listed } : {}
  // The money went back, so it does not matter any more whether it was the right amount.
  if (capture.status === 'REFUNDED') {
    return { kind: 'refunded', chargeKey, providerRef: captureId, amount: normalizeMinorUnits(taken.amountMinor), currency: taken.currency, ...seen }
  }
  if (!isAsked(taken, asked)) {
    throw new PaypalPayloadError(
      `PayPal took ${taken.amountMinor} ${taken.currency} in capture ${captureId}, charge "${chargeKey}" is for ${amount} ${currency}`,
    )
  }
  const payment = { chargeKey, providerRef: captureId, amount, currency, ...seen }
  if (capture.status !== 'PARTIALLY_REFUNDED') return { kind: 'settled', ...payment }
  const refunded = refunds
    .filter((refund) => refund.status !== 'CANCELLED' && refund.status !== 'FAILED')
    .reduce((sum, refund) => sum + parsePositivePaypalMoney(refund.amount).amountMinor, 0n)
  if (refunded === 0n) throw new PaypalPayloadError(`PayPal does not tell how much of capture ${captureId} was refunded`)
  return { kind: 'settled', ...payment, refundedAmount: normalizeMinorUnits(refunded) }
}

/** The refund that a `PAYMENT.CAPTURE.REFUNDED` event is about, or null. `paypalCaptureId` tells you which payment it came from. */
export function paypalEventRefund(event: ProviderEvent): PaypalListedRefund | null {
  if (event.kind !== 'other') return null
  const { event_type: type, resource } = (event.raw ?? {}) as PaypalWebhookEvent
  if (type !== 'PAYMENT.CAPTURE.REFUNDED' || !resource) return null
  return listRefund(resource as PaypalRefund)[0] ?? null
}

function listRefund({ id, status, amount, custom_id: reference }: PaypalRefund): PaypalListedRefund[] {
  if (!id || !amount) return []
  const { amountMinor, currency } = parsePositivePaypalMoney(amount)
  return [{ id, status: status ?? '', amount: normalizeMinorUnits(amountMinor), currency, ...(reference ? { reference } : {}) }]
}

function failed({ chargeKey, providerRef }: PaypalCaptureRequest, status: string, captureId = providerRef): ChargeFailedError {
  return new ChargeFailedError({ chargeKey, providerRef: captureId, status })
}

function pending({ chargeKey, providerRef }: PaypalCaptureRequest): Extract<PaypalCaptureResult, { kind: 'pending' }> {
  return { kind: 'pending', chargeKey, providerRef }
}

function askBuyer({ chargeKey, providerRef }: PaypalCaptureRequest, approvalUrl: string): PaypalCaptureResult {
  return { kind: 'requires_client_action', chargeKey, providerRef, clientSecret: approvalUrl }
}

export function issuesOf(error: unknown): string[] {
  if (!(error instanceof PaypalApiError)) return []
  const details = (error.body as { details?: unknown } | null)?.details
  return Array.isArray(details) ? details.map((detail: { issue?: unknown } | null) => String(detail?.issue)) : []
}

/** PayPal refused the request and did nothing. 408 and 409 leave open what another request does. */
export function isRefusal(error: unknown): boolean {
  return error instanceof PaypalApiError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 409
}
