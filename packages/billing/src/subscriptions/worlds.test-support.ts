// A Stripe and a PayPal that keep subscriptions, for the tests. A period has 30 days, and a payment is 10.00 EUR.
import type Stripe from 'stripe'
import type { ProviderEvent } from '../index.js'
import type { PaypalSubscriptionTransaction } from '../paypal/index.js'
import { type PaypalSubscriptionCalls, paypalSubscriptions } from '../paypal/subscriptions.js'
import type { SubscriptionProvider } from './provider.js'
import { stripeSubscriptions } from './stripe.js'

export const DAY = 24 * 60 * 60_000
export const PRICE = 1000n
export const daysFromNow = (days: number) => new Date(Date.now() + days * DAY)
export const pages = { returnUrl: 'https://app.example/done', cancelUrl: 'https://app.example/plans' }

export interface World {
  provider: SubscriptionProvider
  /** `year` is another price of `pro`. It is paid for 360 days, but only our PayPal knows that. */
  prices: { pro: string; proOld: string; year: string; team: string; unknown: string }
  /** What the provider was asked for with each start. */
  starts: Array<Record<string, unknown>>
  /** The buyer agrees on the page, and nothing is paid so far. Returns the provider's ID. */
  agree(url: string): string
  /** The next period is paid, or the one that is late. Returns the payment. */
  pay(ref: string): string
  /** The next payment fails, and the provider tries again. */
  fail(ref: string): void
  /** The provider gives up. */
  stop(ref: string): void
  /** Money goes back. Returns the message about it. */
  sendBack(paymentRef: string, amount: bigint): ProviderEvent
  setPrice(ref: string, priceRef: string): void
  /** Any message about the subscription. */
  news(ref: string): ProviderEvent
  /** The message about a payment. */
  paid(paymentRef: string): ProviderEvent
  hasEnded(ref: string): boolean
}

let events = 0
/** For the IDs of all worlds, because no provider gives the same one twice. */
let count = 0
const eventId = () => `evt_${++events}`

export type StripeSub = {
  id: string; status: string; metadata: Record<string, string>; customer: string; cancel_at_period_end: boolean; cancel_at: number | null; ended_at: number | null
  items: { data: Array<{ id: string; price: { id: string }; quantity: number; current_period_start: number; current_period_end: number }> }
  default_payment_method: string | null
}
export type StripeInvoice = {
  id: string; sub: string; status: string; billing_reason: string; amount_remaining: number; hosted_invoice_url: string; intent: string; total: number
  lines: { data: Array<{ amount: number; period: { start: number; end: number }; parent?: { subscription_item_details: { subscription_item: string } } }> }
  /** When the money arrived, if that wasn't at once. */
  paid_at?: number
  /** A credit of the customer paid it, and no payment. */
  by_credit?: boolean
}

export function stripeWorld(startedAt = new Date()): World & {
  subs: Map<string, StripeSub>
  invoices: StripeInvoice[]
  client: Stripe
  calls: Array<[name: string, params: unknown]>
  /** Payments that are on their way, such as a bank debit. */
  processing: Set<string>
  /** The bank wants the buyer to confirm the next change. */
  askBank: () => void
} {
  const prices = { pro: 'price_pro', proOld: 'price_pro_old', year: 'price_pro_year', team: 'price_team', unknown: 'price_unknown' }
  const start = Math.floor(startedAt.getTime() / 1000)
  const month = 30 * 24 * 60 * 60
  const sessions = new Map<string, { id: string; status: string; url: string; subscription: string | null; params: Stripe.Checkout.SessionCreateParams }>()
  const subs = new Map<string, StripeSub>()
  const invoices: StripeInvoice[] = []
  const intents = new Map<string, { id: string; created: number; refunds: Array<Record<string, unknown>> }>()
  const starts: Array<Record<string, unknown>> = []
  const calls: Array<[string, unknown]> = []
  const processing = new Set<string>()
  let bank = false
  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
  const missing = () => { throw Object.assign(new Error('No such object'), { type: 'StripeInvalidRequestError', code: 'resource_missing' }) }
  const find = (ref: string): StripeSub => subs.get(ref) ?? missing()

  const invoiceOf = (invoice: StripeInvoice) => copy({
    ...invoice, object: 'invoice', parent: { type: 'subscription_details', subscription_details: { subscription: invoice.sub, metadata: find(invoice.sub).metadata } },
    payments: { data: invoice.by_credit ? [] : [{
      status: invoice.status === 'paid' ? 'paid' : 'open', payment: { type: 'payment_intent', payment_intent: invoice.intent },
      amount_paid: invoice.status === 'paid' ? invoice.total : null, status_transitions: { paid_at: invoice.paid_at ?? null },
    }] },
  })
  const addInvoice = (sub: StripeSub, status: string, billing_reason: string) => {
    const { current_period_start, current_period_end } = sub.items.data[0]!
    const id = ++count
    const invoice = {
      id: `in_${id}`, sub: sub.id, status, billing_reason, amount_remaining: status === 'paid' ? 0 : Number(PRICE), hosted_invoice_url: `https://invoice.stripe.com/in_${id}`, intent: `pi_${id}`, total: Number(PRICE),
      lines: { data: [{ amount: Number(PRICE), period: { start: current_period_start, end: current_period_end } }] },
    }
    invoices.unshift(invoice)
    intents.set(invoice.intent, { id: invoice.intent, created: current_period_start, refunds: [] })
    return invoice
  }
  const moveOn = (sub: StripeSub) => {
    const item = sub.items.data[0]!
    item.current_period_start = item.current_period_end
    item.current_period_end += month
  }
  const message = (type: string, object: unknown): ProviderEvent => {
    const id = eventId()
    return { eventId: id, kind: 'other', raw: { id, object: 'event', type, livemode: false, data: { object } } }
  }

  const client = {
    checkout: { sessions: {
      async create(params: Stripe.Checkout.SessionCreateParams, options: { idempotencyKey: string }) {
        starts.push({ ...params, ...options })
        if (params.customer === 'cus_deleted') throw Object.assign(new Error('No such customer'), { code: 'resource_missing', param: 'customer' })
        const id = `cs_${++count}`
        const session = { id, status: 'open', url: `https://checkout.stripe.com/${id}`, subscription: null, params }
        sessions.set(id, session)
        return copy(session)
      },
      retrieve: async (id: string) => copy(sessions.get(id) ?? missing()),
      async expire(id: string) {
        const session = sessions.get(id) ?? missing()
        if (session.status !== 'open') throw new Error('Only Checkout Sessions with a status in ["open"] can be expired')
        session.status = 'expired'
        return copy(session)
      },
    } },
    subscriptions: {
      retrieve: async (id: string) => copy(find(id)),
      async update(id: string, params: Stripe.SubscriptionUpdateParams) {
        calls.push(['subscriptions.update', params])
        const sub = find(id)
        if (params.items && bank) {
          bank = false
          return copy({ ...sub, pending_update: { expires_at: 1 }, latest_invoice: addInvoice(sub, 'open', 'subscription_update') })
        }
        const [change] = params.items ?? []
        if (change) Object.assign(sub.items.data[0]!, { price: { id: change.price }, quantity: change.quantity })
        if (params.cancel_at_period_end !== undefined) sub.cancel_at_period_end = params.cancel_at_period_end
        if (params.cancel_at === '') sub.cancel_at = null
        if (params.default_payment_method === '') sub.default_payment_method = null
        return copy({ ...sub, pending_update: null, latest_invoice: null })
      },
      async cancel(id: string) {
        const sub = find(id)
        if (sub.status === 'canceled') missing()
        Object.assign(sub, { status: 'canceled', ended_at: Math.floor(Date.now() / 1000) })
        return copy(sub)
      },
    },
    invoices: { async list({ subscription, status, limit = 10 }: { subscription: string; status?: string; limit?: number }) {
      const found = invoices.filter((invoice) => invoice.sub === subscription && (!status || invoice.status === status))
      return { data: found.slice(0, limit).map(invoiceOf), has_more: found.length > limit }
    } },
    paymentIntents: { async retrieve(id: string) {
      const intent = intents.get(id) ?? missing()
      const taken = invoices.some((invoice) => invoice.intent === id && invoice.status === 'paid')
      return copy({ id, status: processing.has(id) ? 'processing' : undefined, currency: 'eur', created: intent.created, amount_received: taken ? Number(PRICE) : 0, latest_charge: { created: intent.created, refunds: { data: intent.refunds, has_more: false } } })
    } },
    invoicePayments: { list: async ({ payment }: { payment: { payment_intent: string } }) => ({
      data: invoices.filter(({ intent }) => intent === payment.payment_intent).map((invoice) => ({ invoice: invoiceOf(invoice) })),
    }) },
    customers: { async update(id: string, params: unknown) { calls.push(['customers.update', params]); return { id } } },
    billingPortal: { sessions: { async create(params: unknown) { calls.push(['billingPortal.sessions.create', params]); return { url: 'https://billing.stripe.com/p/1' } } } },
  } as unknown as Stripe

  return {
    provider: stripeSubscriptions('sk_test_1', { stripe: client, plans: { pro: [prices.pro, prices.proOld, prices.year], team: prices.team } }),
    prices, starts, subs, invoices, client, calls, processing,
    askBank() { bank = true },
    agree(url) {
      const session = [...sessions.values()].find((one) => one.url === url)
      if (session?.status !== 'open') throw new Error('this page is closed')
      const { params } = session
      const id = `sub_${++count}`
      const [line] = params.line_items!
      const sub: StripeSub = {
        id, status: 'active', metadata: params.subscription_data!.metadata as Record<string, string>, customer: params.customer ?? `cus_${id}`,
        cancel_at_period_end: false, cancel_at: null, ended_at: null, default_payment_method: 'pm_1',
        items: { data: [{ id: `si_${id}`, price: { id: line!.price! }, quantity: line!.quantity!, current_period_start: start, current_period_end: start + month }] },
      }
      subs.set(id, sub)
      Object.assign(session, { status: 'complete', subscription: id })
      addInvoice(sub, 'open', 'subscription_create')
      return id
    },
    pay(ref) {
      const sub = find(ref)
      let invoice = invoices.find((one) => one.sub === ref && one.status === 'open')
      if (!invoice) {
        moveOn(sub)
        invoice = addInvoice(sub, 'open', 'subscription_cycle')
      }
      Object.assign(invoice, { status: 'paid', amount_remaining: 0 })
      if (sub.status !== 'canceled') sub.status = 'active'
      return invoice.intent
    },
    fail(ref) {
      const sub = find(ref)
      moveOn(sub)
      addInvoice(sub, 'open', 'subscription_cycle')
      sub.status = 'past_due'
    },
    stop(ref) { find(ref).status = 'unpaid' },
    sendBack(paymentRef, amount) {
      const refund = { id: `re_${String(++count).padStart(16, '0')}`, object: 'refund', status: 'succeeded', amount: Number(amount), currency: 'eur', created: Math.floor(Date.now() / 1000), payment_intent: paymentRef, metadata: {} }
      intents.get(paymentRef)!.refunds.push(refund)
      return message('refund.created', refund)
    },
    setPrice(ref, priceRef) { find(ref).items.data[0]!.price.id = priceRef },
    news: (ref) => message('customer.subscription.updated', copy(find(ref))),
    paid: (paymentRef) => message('invoice.paid', invoiceOf(invoices.find(({ intent }) => intent === paymentRef)!)),
    hasEnded: (ref) => find(ref).status === 'canceled',
  }
}

type PaypalSub = {
  id: string; planId: string; state: string; customId: string; quantity: string; startAt: string; createdAt: string; url: string
  lastPaidAt?: number; nextBillingAt?: number; owes?: boolean; next: number
}

export function paypalWorld(startedAt = new Date()): World & { subs: Map<string, PaypalSub>; calls: PaypalSubscriptionCalls } {
  const plan = (letter: string) => `P-${letter.repeat(24)}`
  const prices = { pro: plan('A'), proOld: plan('B'), team: plan('C'), unknown: plan('D'), year: plan('E') }
  const subs = new Map<string, PaypalSub>()
  const payments = new Map<string, PaypalSubscriptionTransaction & { sub: string }>()
  const starts: Array<Record<string, unknown>> = []
  const find = (ref: string): PaypalSub => {
    const sub = subs.get(ref)
    if (!sub) throw new Error('PAYPAL_SUBSCRIPTION_REQUEST_FAILED')
    return sub
  }
  const money = { currency: 'EUR', amountMinor: PRICE }
  const iso = (time: number) => new Date(time).toISOString()
  const daysOf = ({ planId }: PaypalSub) => (planId === prices.year ? 360 : 30)

  const calls: PaypalSubscriptionCalls = {
    async createSubscription(input) {
      starts.push({ ...input })
      const id = `I-SUB${++count}`
      const sub: PaypalSub = {
        id, planId: input.planId, state: 'APPROVAL_PENDING', customId: input.customId, quantity: String(input.quantity ?? 1), createdAt: startedAt.toISOString(),
        startAt: input.startAt ?? startedAt.toISOString(), url: `https://www.paypal.com/webapps/billing/subscriptions?ba_token=${id}`, next: startedAt.getTime(),
      }
      subs.set(id, sub)
      return calls.getSubscription(id)
    },
    async getSubscription(id) {
      const sub = find(id)
      return {
        id, planId: sub.planId, state: sub.state, customId: sub.customId, quantity: sub.quantity, startAt: sub.startAt, createdAt: sub.createdAt,
        cycles: [{ tenure: 'REGULAR', sequence: 1, unit: 'DAY', count: daysOf(sub), total: 0 }],
        outstanding: { currency: 'EUR', amountMinor: sub.owes ? PRICE : 0n },
        ...(sub.lastPaidAt === undefined ? {} : { lastPayment: { at: iso(sub.lastPaidAt), amount: money } }),
        // It is gone after the end, and after a failed payment it is the time of the next try.
        ...(sub.state === 'ACTIVE' && sub.nextBillingAt ? { nextBillingAt: iso(sub.nextBillingAt) } : {}),
        ...(sub.state === 'APPROVAL_PENDING' ? { approvalUrl: sub.url } : {}),
      }
    },
    async cancelSubscription({ subscriptionId }) {
      const sub = find(subscriptionId)
      if (sub.state === 'CANCELLED') throw new Error('PAYPAL_SUBSCRIPTION_REQUEST_FAILED')
      sub.state = 'CANCELLED'
    },
    async reviseSubscription({ subscriptionId, planId, quantity }) {
      // The buyer agrees at once.
      Object.assign(find(subscriptionId), { planId, ...(quantity ? { quantity: String(quantity) } : {}) })
      return { approvalUrl: `https://www.paypal.com/webapps/billing/subscriptions/update?ba_token=${subscriptionId}` }
    },
    listSubscriptionTransactions: async ({ subscriptionId, startAt, endAt }) =>
      [...payments.values()].filter(({ sub, at }) => sub === subscriptionId && at >= startAt && at <= endAt).map(({ sub: _sub, ...payment }) => payment),
  }

  return {
    provider: paypalSubscriptions(calls, { plans: { pro: [prices.pro, prices.proOld, prices.year], team: prices.team } }),
    prices, starts, subs, calls,
    agree(url) {
      const sub = [...subs.values()].find((one) => one.url === url)
      if (sub?.state !== 'APPROVAL_PENDING') throw new Error('this page is closed')
      sub.state = 'APPROVED'
      return sub.id
    },
    pay(ref) {
      const sub = find(ref)
      const id = `SALE${++count}`
      payments.set(id, { id, sub: ref, state: 'COMPLETED', at: iso(sub.next), gross: money })
      const next = sub.next + daysOf(sub) * DAY
      Object.assign(sub, { lastPaidAt: sub.next, next, nextBillingAt: next, owes: false })
      if (sub.state !== 'CANCELLED') sub.state = 'ACTIVE'
      return id
    },
    fail(ref) { Object.assign(find(ref), { owes: true, nextBillingAt: Date.now() + 5 * DAY }) },
    stop(ref) { find(ref).state = 'SUSPENDED' },
    sendBack(paymentRef, amount) {
      const payment = payments.get(paymentRef)!
      const refundRef = `REFUND${++count}`
      // Only a refund of everything at once has the state for it. After several parts it stays like this.
      payments.set(paymentRef, { ...payment, state: amount === PRICE ? 'REFUNDED' : 'PARTIALLY_REFUNDED' })
      return {
        eventId: eventId(), kind: 'refund', refundKey: `refund:${paymentRef}:${refundRef}`, chargeKey: paymentRef, providerChargeId: paymentRef,
        providerRef: refundRef, amount, currency: 'EUR', subscriptionId: payment.sub, period: payment.at.slice(0, 7),
      }
    },
    setPrice(ref, priceRef) { find(ref).planId = priceRef },
    news: (ref) => ({ eventId: eventId(), kind: 'other', raw: { event_type: 'BILLING.SUBSCRIPTION.UPDATED', resource: { id: ref } } }),
    paid(paymentRef) {
      const { sub, at } = payments.get(paymentRef)!
      return { eventId: eventId(), kind: 'settlement', chargeKey: paymentRef, providerRef: paymentRef, amount: PRICE, currency: 'EUR', subscriptionId: sub, period: at.slice(0, 7), paidAt: at }
    },
    hasEnded: (ref) => find(ref).state === 'CANCELLED',
  }
}
