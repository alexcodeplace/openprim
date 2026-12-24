import type { ProviderEvent } from '../index.js'
import {
  planPrices, type PlanPrices, type SubscriptionNews, type SubscriptionPayment, type SubscriptionProvider, type SubscriptionReading, type SubscriptionStatus,
} from '../subscriptions/provider.js'
import type { PaypalProvider } from './index.js'
import type { PaypalBillingCycle, PaypalSubscription } from './subscription-management.js'

const HOUR = 60 * 60_000
const DAY = 24 * HOUR
/** The payments that took money, also when some or all of it went back since. */
const PAID = new Set(['COMPLETED', 'PARTIALLY_REFUNDED', 'REFUNDED'])

export type PaypalSubscriptionCalls = Pick<PaypalProvider, 'createSubscription' | 'getSubscription' | 'cancelSubscription' | 'reviseSubscription' | 'listSubscriptionTransactions'>

/**
 * Subscriptions at PayPal. `paypal` is the provider that also takes your payments, and `plans` has PayPal's plan IDs: `{ pro: 'P-…' }`.
 * For seats, a plan needs `quantity_supported`.
 */
export function paypalSubscriptions(paypal: PaypalSubscriptionCalls, { plans }: { plans: PlanPrices }): SubscriptionProvider {
  const { priceOf, planOf } = planPrices(plans)

  async function readStart(startRef: string) {
    const { state, approvalUrl } = await paypal.getSubscription(startRef)
    if (state !== 'APPROVAL_PENDING') return { kind: 'agreed', providerRef: startRef } as const
    return approvalUrl ? { kind: 'open', url: approvalUrl } as const : { kind: 'gone' } as const
  }

  return {
    provider: 'paypal',
    changeIsPaid: 'next_payment',
    priceOf,
    planOf,

    async start({ key, priceRef, seats, trialDays, firstPaymentAt, returnUrl, cancelUrl }) {
      const startAt = firstPaymentAt ?? (trialDays ? new Date(Date.now() + trialDays * DAY) : undefined)
      const { id, approvalUrl } = await paypal.createSubscription({
        planId: priceRef, customId: key, idempotencyKey: key, returnUrl, cancelUrl,
        // A plan without `quantity_supported` takes none, not even 1.
        ...(seats === 1 ? {} : { quantity: seats }),
        ...(startAt ? { startAt: startAt.toISOString() } : {}),
      })
      if (!approvalUrl) throw new Error(`PayPal gave no page for ${id}`)
      return { startRef: id, providerRef: id, url: approvalUrl }
    },

    readStart,
    // PayPal can't close its page. When somebody uses it all the same, the store sees two subscriptions and ends one.
    closeStart: readStart,

    async read(providerRef, news): Promise<SubscriptionReading> {
      const subscription = await paypal.getSubscription(providerRef)
      const { state, planId, customId, quantity, lastPayment, startAt, outstanding } = subscription
      const lastPaidAt = newest(lastPayment && new Date(lastPayment.at), news?.payment?.paidAt)

      const payments = lastPaidAt ? await readPayments(paypal, providerRef, lastPaidAt) : []
      const known = news?.payment
      if (known && !payments.some(({ paymentRef }) => paymentRef === known.paymentRef)) {
        payments.push({ ...known, refunded: false, refunds: [], current: isLast(known.paidAt, lastPaidAt!) })
      }

      const trialEnd = trialEndOf(subscription)
      let status: SubscriptionStatus
      if (state === 'APPROVAL_PENDING') status = 'waiting'
      else if (state === 'APPROVED') status = 'agreed'
      else if (state === 'SUSPENDED') status = 'stopped'
      else if (state === 'CANCELLED' || state === 'EXPIRED') status = 'ended'
      else if (!lastPaidAt) status = trialEnd ? 'trial' : 'agreed'
      else status = outstanding && outstanding.amountMinor > 0n ? 'late' : 'active'

      const agreed = startAt !== undefined && status !== 'waiting' && status !== 'agreed'
      return {
        providerRef, status, payments,
        key: customId,
        priceRef: planId,
        seats: quantity ? Number(quantity) : 1,
        paidUntil: lastPaidAt ? paidUntil(subscription, lastPaidAt, trialEnd) : agreed ? trialEnd : undefined,
      }
    },

    async change({ providerRef, priceRef, seats, returnUrl, cancelUrl }) {
      const { quantity } = await paypal.getSubscription(providerRef)
      const { approvalUrl, approvalProblem } = await paypal.reviseSubscription({
        subscriptionId: providerRef, planId: priceRef, idempotencyKey: crypto.randomUUID(), returnUrl, cancelUrl,
        ...(seats === 1 && (quantity ?? '1') === '1' ? {} : { quantity: seats }),
      })
      if (approvalProblem) throw new Error(`PayPal's answer to the change of ${providerRef} was not understood: ${approvalProblem}`)
      return { url: approvalUrl }
    },

    async end(providerRef) {
      try {
        await paypal.cancelSubscription({ subscriptionId: providerRef, reason: 'Canceled', idempotencyKey: `end-${providerRef}`.slice(0, 38) })
      } catch (error) {
        const { state } = await paypal.getSubscription(providerRef)
        if (state !== 'CANCELLED' && state !== 'EXPIRED') throw error
      }
    },

    newsOf: async (event) => newsOf(event),
  }
}

async function readPayments(paypal: PaypalSubscriptionCalls, subscriptionId: string, lastPaidAt: Date): Promise<SubscriptionPayment[]> {
  // PayPal lists 31 days at most.
  const list = await paypal.listSubscriptionTransactions({
    subscriptionId,
    startAt: new Date(lastPaidAt.getTime() - 29 * DAY).toISOString(),
    endAt: new Date(Math.max(Math.min(lastPaidAt.getTime() + DAY, Date.now()), lastPaidAt.getTime() + 1000)).toISOString(),
  })
  return list.filter(({ state }) => PAID.has(state)).map(({ id, state, at, gross }) => ({
    paymentRef: id, amount: gross.amountMinor, currency: gross.currency, paidAt: new Date(at),
    current: isLast(new Date(at), lastPaidAt), refunded: state === 'REFUNDED', refunds: [],
  }))
}

/** The list can be behind, so an older payment in it isn't the last one only because nothing newer is there. */
const isLast = (paidAt: Date, lastPaidAt: Date) => paidAt.getTime() > lastPaidAt.getTime() - 12 * HOUR

const newest = (...dates: Array<Date | undefined>): Date | undefined =>
  dates.flatMap((date) => date ?? []).sort((a, b) => b.getTime() - a.getTime())[0]

/** The trial of the plan, or the one that `start` made by moving the first payment. */
function trialEndOf({ startAt, createdAt, cycles = [] }: PaypalSubscription): Date | undefined {
  if (!startAt) return undefined
  const start = new Date(startAt)
  const trials = cycles.filter(({ tenure }) => tenure === 'TRIAL')
  if (trials.length > 0) return trials.reduce((end, cycle) => later(end, cycle, cycle.total || 1), start)
  return createdAt && start.getTime() - Date.parse(createdAt) > 12 * HOUR ? start : undefined
}

/**
 * PayPal's next billing time is no proof that anything was paid, and it is gone after a cancellation. So this counts from the last
 * payment, and takes PayPal's time only when it is not later than that.
 */
function paidUntil({ state, cycles = [], nextBillingAt }: PaypalSubscription, lastPaidAt: Date, trialEnd: Date | undefined): Date | undefined {
  const next = state === 'ACTIVE' && nextBillingAt ? new Date(nextBillingAt) : undefined
  const inTrial = trialEnd !== undefined && lastPaidAt.getTime() < trialEnd.getTime() - 12 * HOUR
  const cycle = cycles.find(({ tenure }) => tenure === (inTrial ? 'TRIAL' : 'REGULAR'))
  if (!cycle) return next && next > lastPaidAt ? next : undefined
  const end = later(lastPaidAt, cycle, 1)
  return next && next > lastPaidAt && next.getTime() < end.getTime() + DAY ? next : end
}

/** A month after January 31 is the last day of February. */
function later(from: Date, { unit, count }: PaypalBillingCycle, times: number): Date {
  const amount = count * times
  if (unit === 'DAY' || unit === 'WEEK') return new Date(from.getTime() + amount * (unit === 'WEEK' ? 7 : 1) * DAY)
  const date = new Date(from)
  date.setUTCMonth(date.getUTCMonth() + amount * (unit === 'YEAR' ? 12 : 1))
  if (date.getUTCDate() !== from.getUTCDate()) date.setUTCDate(0)
  return date
}

function newsOf(event: ProviderEvent): SubscriptionNews | undefined {
  if (event.kind === 'settlement' || event.kind === 'refund') {
    const { subscriptionId: providerRef, amount, currency } = event
    if (!providerRef?.startsWith('I-')) return undefined
    if (event.kind === 'settlement') {
      const paymentRef = event.providerRef
      return { providerRef, paymentRef, payment: { paymentRef, amount, currency, paidAt: new Date(event.paidAt ?? Date.now()) } }
    }
    const { providerChargeId: paymentRef, providerRef: refundRef, requestKey } = event
    return { providerRef, paymentRef, refund: { paymentRef, refundRef, amount, currency, requestKey } }
  }
  if (event.kind !== 'other') return undefined
  const { event_type: type, resource } = (event.raw ?? {}) as { event_type?: unknown; resource?: Record<string, unknown> }
  if (typeof type !== 'string' || !resource) return undefined
  if (type.startsWith('BILLING.SUBSCRIPTION.') && typeof resource.id === 'string') {
    return { providerRef: resource.id, key: typeof resource.custom_id === 'string' ? resource.custom_id : undefined }
  }
  const paid = resource.billing_agreement_id
  return type.startsWith('PAYMENT.SALE.') && typeof paid === 'string' ? { providerRef: paid } : undefined
}
