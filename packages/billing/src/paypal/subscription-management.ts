import { isOutboundFetchError, outboundFetch, readBoundedBytes, remainingMs } from '@openprim/util/outbound-fetch'
import { decimalToMinorUnits, minorUnitsToDecimal } from './types.js'

/** Statuses whose response has no body (a Response for them must be built with a null body). */
const NULL_BODY = new Set([101, 103, 204, 205, 304])

/** Opt-in subscription management wire contract; host owns paid entitlement and scheduling. */
export type PaypalSubscriptionErrorCode = 'PAYPAL_SUBSCRIPTION_INVALID_INPUT' | 'PAYPAL_SUBSCRIPTION_INVALID_RESPONSE' | 'PAYPAL_SUBSCRIPTION_REQUEST_FAILED'
export class PaypalSubscriptionError extends Error {
  override readonly name = 'PaypalSubscriptionError'
  constructor(readonly code: PaypalSubscriptionErrorCode, readonly field: string) { super(`${code}: ${field}`) }
}
export function isPaypalSubscriptionError(error: unknown): error is PaypalSubscriptionError {
  return typeof error === 'object' && error !== null && 'code' in error && 'message' in error && typeof error.message === 'string'
    && ['PAYPAL_SUBSCRIPTION_INVALID_INPUT', 'PAYPAL_SUBSCRIPTION_INVALID_RESPONSE', 'PAYPAL_SUBSCRIPTION_REQUEST_FAILED'].includes(String(error.code))
}
export interface PaypalRecurringPrice { readonly currency: string; readonly amountMinor: bigint; readonly sequence: number }
export interface PaypalSubscriptionInput {
  readonly planId: string; readonly customId: string; readonly idempotencyKey: string
  readonly returnUrl: string; readonly cancelUrl: string; readonly recurring?: PaypalRecurringPrice
  /** How many of the plan, such as seats. The plan needs `quantity_supported` at PayPal. */
  readonly quantity?: number
  /** When PayPal takes the first payment, for example after a trial. It is an ISO date in the future. */
  readonly startAt?: string
}
export interface PaypalSubscriptionRevisionInput {
  readonly subscriptionId: string; readonly planId: string; readonly idempotencyKey: string
  readonly returnUrl: string; readonly cancelUrl: string; readonly recurring?: PaypalRecurringPrice
  readonly quantity?: number
}
export interface PaypalSubscriptionMoney { readonly currency: string; readonly amountMinor: bigint }
/** How often a plan is paid. `total` is 0 when it has no end. */
export interface PaypalBillingCycle {
  readonly tenure: 'TRIAL' | 'REGULAR'; readonly sequence: number; readonly unit: 'DAY' | 'WEEK' | 'MONTH' | 'YEAR'; readonly count: number; readonly total: number
}
export interface PaypalSubscription {
  readonly id: string; readonly planId: string; readonly state: string
  readonly customId?: string; readonly quantity?: string; readonly startAt?: string; readonly nextBillingAt?: string
  readonly lastPayment?: { readonly at: string; readonly amount: PaypalSubscriptionMoney }
  readonly outstanding?: PaypalSubscriptionMoney
  readonly recurringPrices?: readonly { readonly sequence: number; readonly price: PaypalSubscriptionMoney }[]
  /** The rhythm of the plan, if PayPal says it. */
  readonly cycles?: readonly PaypalBillingCycle[]
  readonly createdAt?: string
  /** Where the buyer agrees, as long as they have not. */
  readonly approvalUrl?: string
}
export interface PaypalSubscriptionStateInput { readonly subscriptionId: string; readonly reason: string; readonly idempotencyKey: string }
export interface PaypalSubscriptionRevision {
  /** Send the buyer here. The subscription stays as it is until they agree. */
  readonly approvalUrl?: string
  /**
   * PayPal accepted the change, but its answer about the buyer's approval was not understood, so there is no `approvalUrl`. It says
   * which part. The change is not done: the subscription has the new plan only when `getSubscription` says so.
   */
  readonly approvalProblem?: string
}
export interface PaypalSubscriptionTransaction {
  readonly id: string; readonly state: string; readonly at: string; readonly gross: PaypalSubscriptionMoney
}
export interface PaypalSubscriptionTransactionQuery { readonly subscriptionId: string; readonly startAt: string; readonly endAt: string }

const INPUT: PaypalSubscriptionErrorCode = 'PAYPAL_SUBSCRIPTION_INVALID_INPUT'
const OUTPUT: PaypalSubscriptionErrorCode = 'PAYPAL_SUBSCRIPTION_INVALID_RESPONSE'
/** The currencies that PayPal takes for a subscription. */
export const SUBSCRIPTION_CURRENCIES: ReadonlySet<string> = new Set(['AUD','BRL','CAD','CHF','CZK','DKK','EUR','GBP','HKD','HUF','ILS','JPY','MXN','MYR','NOK','NZD','PHP','PLN','SEK','SGD','THB','TWD','USD'])
function fail(code: PaypalSubscriptionErrorCode, field: string): never { throw new PaypalSubscriptionError(code, field) }
function object(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail(OUTPUT, field)
  return value as Record<string, unknown>
}
function text(value: unknown, field: string, code = INPUT, max = 127): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > max || !/^[\x20-\x7e]+$/.test(value)) return fail(code, field)
  return value
}
export function subscriptionResourceId(value: string, kind: 'I' | 'P', code = INPUT): string {
  if (typeof value !== 'string' || !(kind === 'I' ? /^I-[A-Z0-9]{3,48}$/ : /^P-[A-Z0-9]{24}$/).test(value)) return fail(code, `${kind} resource ID`)
  return value
}
function httpsUrl(value: string, field: string, code = INPUT): URL {
  try {
    if (typeof value !== 'string' || value.length > 4000 || value.trim() !== value || /[\x00-\x20\\]/.test(value)) return fail(code, field)
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) return fail(code, field)
    return url
  } catch { return fail(code, field) }
}
function instant(value: unknown, field: string, code = OUTPUT): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return fail(code, field)
  const date = new Date(value)
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,19) !== value.slice(0,19)) return fail(code, field)
  return date.toISOString()
}
function money(value: unknown, field: string): PaypalSubscriptionMoney {
  const row = object(value, field)
  if (typeof row.currency_code !== 'string' || !SUBSCRIPTION_CURRENCIES.has(row.currency_code) || typeof row.value !== 'string' || !/^(0|[1-9][0-9]{0,17})(?:\.[0-9]{1,2})?$/.test(row.value)) return fail(OUTPUT, field)
  try { return { currency: row.currency_code, amountMinor: decimalToMinorUnits(row.value, row.currency_code) } }
  catch { return fail(OUTPUT, field) }
}
export function subscriptionCreateBody(input: PaypalSubscriptionInput | PaypalSubscriptionRevisionInput): Record<string, unknown> {
  const planId = subscriptionResourceId(input.planId, 'P')
  const key = text(input.idempotencyKey, 'idempotencyKey', INPUT, 38)
  if (!/^[A-Za-z0-9._:-]+$/.test(key)) return fail(INPUT, 'idempotencyKey')
  const body: Record<string, unknown> = { plan_id: planId, application_context: {
    return_url: httpsUrl(input.returnUrl, 'returnUrl').href, cancel_url: httpsUrl(input.cancelUrl, 'cancelUrl').href,
    shipping_preference: 'NO_SHIPPING',
  } }
  if ('customId' in input) body.custom_id = text(input.customId, 'customId')
  if ('startAt' in input && input.startAt !== undefined) body.start_time = instant(input.startAt, 'startAt', INPUT)
  if (input.quantity !== undefined) {
    if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > 999_999_999) return fail(INPUT, 'quantity')
    body.quantity = String(input.quantity)
  }
  if (input.recurring) {
    const { currency, amountMinor, sequence } = input.recurring
    if (!SUBSCRIPTION_CURRENCIES.has(currency) || typeof amountMinor !== 'bigint' || amountMinor <= 0n || amountMinor > 999_999_999_999_999_999n
      || !Number.isInteger(sequence) || sequence < 1 || sequence > 12) return fail(INPUT, 'recurring price')
    let value: string
    try { value = minorUnitsToDecimal(amountMinor, currency) } catch { return fail(INPUT, 'recurring price') }
    body.plan = { billing_cycles: [{ sequence, pricing_scheme: { fixed_price: { currency_code: currency, value } } }] }
  }
  return body
}
/** Only what is understood, because nothing else depends on it. */
function billingCycles(plan: Record<string, unknown>): PaypalBillingCycle[] {
  return (plan.billing_cycles as unknown[]).flatMap((value): PaypalBillingCycle[] => {
    const { tenure_type: tenure, sequence, frequency, total_cycles: total = 0 } = value as Record<string, unknown>
    const { interval_unit: unit, interval_count: count = 1 } = (frequency ?? {}) as Record<string, unknown>
    if ((tenure !== 'TRIAL' && tenure !== 'REGULAR') || !(unit === 'DAY' || unit === 'WEEK' || unit === 'MONTH' || unit === 'YEAR')) return []
    if (!Number.isInteger(sequence) || !Number.isInteger(count) || Number(count) < 1 || !Number.isInteger(total)) return []
    return [{ tenure, sequence: Number(sequence), unit, count: Number(count), total: Number(total) }]
  }).sort((a, b) => a.sequence - b.sequence)
}
export function subscriptionSnapshot(value: unknown, expectedId?: string): PaypalSubscription {
  const row = object(value, 'subscription')
  const id = subscriptionResourceId(row.id as string, 'I', OUTPUT)
  if (expectedId !== undefined && id !== expectedId) return fail(OUTPUT, 'subscription identity')
  const planId = subscriptionResourceId(row.plan_id as string, 'P', OUTPUT)
  if (!['APPROVAL_PENDING','APPROVED','ACTIVE','SUSPENDED','CANCELLED','EXPIRED'].includes(String(row.status))) return fail(OUTPUT, 'subscription status')
  const result: PaypalSubscription = { id, planId, state: String(row.status),
    ...(row.custom_id === undefined ? {} : { customId: text(row.custom_id, 'customId', OUTPUT) }),
    ...(row.start_time === undefined ? {} : { startAt: instant(row.start_time, 'start time') }),
  }
  let quantity: string | undefined
  if (row.quantity !== undefined) {
    if (typeof row.quantity !== 'string' || !/^[1-9][0-9]{0,8}$/.test(row.quantity)) return fail(OUTPUT, 'quantity')
    quantity = row.quantity
  }
  const billing = row.billing_info === undefined ? {} : object(row.billing_info, 'billing info')
  const last = billing.last_payment === undefined ? undefined : object(billing.last_payment, 'last payment')
  let recurringPrices: Array<{ sequence: number; price: PaypalSubscriptionMoney }> | undefined
  let cycles: PaypalBillingCycle[] = []
  if (row.plan !== undefined) {
    const plan = object(row.plan, 'expanded plan')
    if (!Array.isArray(plan.billing_cycles) || plan.billing_cycles.length > 12) return fail(OUTPUT, 'billing cycles')
    const sequences = new Set<number>()
    recurringPrices = plan.billing_cycles.map(value => object(value, 'billing cycle')).filter(cycle => {
      if (!['REGULAR','TRIAL'].includes(String(cycle.tenure_type))) return fail(OUTPUT, 'cycle tenure')
      return cycle.tenure_type === 'REGULAR'
    }).map(cycle => {
      if (!Number.isInteger(cycle.sequence) || Number(cycle.sequence) < 1 || Number(cycle.sequence) > 12 || sequences.has(Number(cycle.sequence))) return fail(OUTPUT, 'cycle sequence')
      sequences.add(Number(cycle.sequence))
      return { sequence: Number(cycle.sequence), price: money(object(cycle.pricing_scheme, 'pricing scheme').fixed_price, 'recurring price') }
    })
    cycles = billingCycles(plan)
  }
  return { ...result,
    ...(recurringPrices === undefined ? {} : { recurringPrices }),
    ...(cycles.length === 0 ? {} : { cycles }),
    ...(typeof row.create_time !== 'string' || Number.isNaN(Date.parse(row.create_time)) ? {} : { createdAt: new Date(row.create_time).toISOString() }),
    ...(quantity === undefined ? {} : { quantity }),
    ...(billing.next_billing_time === undefined ? {} : { nextBillingAt: instant(billing.next_billing_time, 'next billing time') }),
    ...(last === undefined ? {} : { lastPayment: { at: instant(last.time, 'last payment time'), amount: money(last.amount, 'last payment amount') } }),
    ...(billing.outstanding_balance === undefined ? {} : { outstanding: money(billing.outstanding_balance, 'outstanding balance') }),
  }
}
/** PayPal's pages for the buyer's approval: of a new subscription, of a change, and an older one. */
const APPROVAL_PAGES = ['/webapps/billing/subscriptions', '/webapps/billing/subscriptions/update', '/agreements/approve']
export function subscriptionApproval(value: unknown, apiBase: string): { readonly approvalUrl?: string } {
  const row = object(value, 'approval response')
  if (row.links === undefined) return {}
  if (!Array.isArray(row.links) || row.links.length > 32) return fail(OUTPUT, 'approval links')
  const links = row.links.map(item => object(item, 'approval link')).filter(item => item.rel === 'approve')
  if (links.length === 0) return {}
  if (links.length !== 1 || (links[0]!.method !== undefined && links[0]!.method !== 'GET')) return fail(OUTPUT, 'approval link')
  const url = httpsUrl(links[0]!.href as string, 'approval URL', OUTPUT)
  const host = apiBase === 'https://api-m.sandbox.paypal.com' ? 'www.sandbox.paypal.com' : 'www.paypal.com'
  if (url.host !== host || !APPROVAL_PAGES.includes(url.pathname)) return fail(OUTPUT, 'approval URL')
  if (!url.searchParams.get('ba_token')) return fail(OUTPUT, 'approval token')
  return { approvalUrl: url.href }
}
/** PayPal has accepted the change by now, so an answer that can't be read is part of the result and no error. */
export function subscriptionRevision(value: unknown, apiBase: string): PaypalSubscriptionRevision {
  try {
    return subscriptionApproval(value, apiBase)
  } catch (error) {
    if (!isPaypalSubscriptionError(error)) throw error
    return { approvalProblem: error.field }
  }
}
export function subscriptionTransactionPath(input: PaypalSubscriptionTransactionQuery): string {
  const id = subscriptionResourceId(input.subscriptionId, 'I')
  const start = instant(input.startAt, 'startAt', INPUT), end = instant(input.endAt, 'endAt', INPUT)
  const duration = Date.parse(end) - Date.parse(start)
  if (duration <= 0 || duration > 31 * 86400000) return fail(INPUT, 'transaction window')
  return `/v1/billing/subscriptions/${id}/transactions?${new URLSearchParams({ start_time: start, end_time: end })}`
}
export function subscriptionTransactions(value: unknown): readonly PaypalSubscriptionTransaction[] {
  const row = object(value, 'transactions')
  if (!Array.isArray(row.transactions) || row.transactions.length > 32767) return fail(OUTPUT, 'transactions')
  if (row.total_pages !== undefined && (!Number.isInteger(row.total_pages) || Number(row.total_pages) > 1 || Number(row.total_pages) < 0)) return fail(OUTPUT, 'incomplete transaction pages')
  if (row.total_items !== undefined && row.total_items !== row.transactions.length) return fail(OUTPUT, 'incomplete transaction count')
  if (row.links !== undefined) {
    if (!Array.isArray(row.links) || row.links.some(link => object(link, 'transaction link').rel === 'next')) return fail(OUTPUT, 'incomplete transaction links')
  }
  const seen = new Set<string>()
  return row.transactions.map(value => {
    const tx = object(value, 'transaction'), id = text(tx.id, 'transaction id', OUTPUT, 50)
    if (!/^[A-Za-z0-9-]{3,50}$/.test(id) || seen.has(id)) return fail(OUTPUT, 'transaction identity')
    seen.add(id)
    if (!['COMPLETED','DECLINED','PARTIALLY_REFUNDED','PENDING','REFUNDED','FAILED'].includes(String(tx.status))) return fail(OUTPUT, 'transaction state')
    return { id, state: String(tx.status), at: instant(tx.time, 'transaction time'), gross: money(object(tx.amount_with_breakdown, 'amount breakdown').gross_amount, 'gross amount') }
  })
}

export async function subscriptionRequest<T>(operation: () => Promise<T>): Promise<T> {
  try { return await operation() }
  catch (error) {
    if (isPaypalSubscriptionError(error)) throw error
    throw new PaypalSubscriptionError('PAYPAL_SUBSCRIPTION_REQUEST_FAILED', 'provider request')
  }
}
/**
 * @openprim/util/outbound-fetch: redirect 'manual' (Workers refuse 'error'); a redirect is never followed with the token.
 * The request's deadline ends when the answer arrives; the body is read here within the rest of the budget, so the client's
 * own reads of it never wait on the network.
 */
export async function fetchInTime(input: string | URL | Request, init: RequestInit | undefined, fetcher: typeof fetch): Promise<Response> {
  const started = Date.now()
  const response = await outboundFetch(input, init, { fetch: fetcher, timeoutMs: 15_000 })
  const body = NULL_BODY.has(response.status) ? null : await readBoundedBytes(response, { timeoutMs: remainingMs(started, 15_000) })
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
}
export function subscriptionFetch(base: string, fetcher: typeof fetch): typeof fetch {
  if (!['https://api-m.paypal.com', 'https://api-m.sandbox.paypal.com'].includes(base)) return fail(INPUT, 'API origin')
  return async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    if (url.origin !== base || url.username || url.password) return fail(INPUT, 'request origin')
    try {
      return await fetchInTime(input, init, fetcher)
    } catch (error) {
      if (isOutboundFetchError(error) && error.code === 'redirect') return fail('PAYPAL_SUBSCRIPTION_REQUEST_FAILED', 'redirect')
      throw isOutboundFetchError(error) && error.cause !== undefined ? error.cause : error
    }
  }
}

export function subscriptionStateRequest(input: PaypalSubscriptionStateInput, action: 'suspend' | 'activate' | 'cancel'): { path: string; body: string } {
  const id = subscriptionResourceId(input.subscriptionId, 'I')
  const key = text(input.idempotencyKey, 'idempotencyKey', INPUT, 38)
  if (!/^[A-Za-z0-9._:-]+$/.test(key)) return fail(INPUT, 'idempotencyKey')
  return { path: `/v1/billing/subscriptions/${id}/${action}`, body: JSON.stringify({ reason: text(input.reason, 'reason', INPUT, 128) }) }
}
