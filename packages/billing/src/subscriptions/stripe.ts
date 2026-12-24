import Stripe from 'stripe'
import { InvalidRequestError } from '../errors.js'
import { fromStripeAmount } from '../stripe-amount.js'
import { DEFAULT_API_VERSION } from '../stripe-api-version.js'
import { isLiveKey } from '../stripe-live-key.js'
import {
  planPrices, type PlanPrices, type StartReading, type SubscriptionNews, type SubscriptionPayment, type SubscriptionProvider, type SubscriptionReading,
  type SubscriptionRefund, type SubscriptionStatus,
} from './provider.js'

export type StripeSubscriptionOptions = {
  /** `{ pro: 'price_…' }`. After a new price: `{ pro: ['price_new', 'price_old'] }`. */
  plans: PlanPrices
  /** More for Stripe's page, such as `{ automatic_tax: { enabled: true }, allow_promotion_codes: true }`. */
  checkout?: Omit<Stripe.Checkout.SessionCreateParams, 'mode' | 'line_items' | 'success_url' | 'cancel_url' | 'return_url' | 'customer' | 'customer_email'>
  /** A client of your own. It needs the API version 2025-03-31.basil or a later one. */
  stripe?: Stripe
  apiVersion?: string
}

/** Marks what this file makes at Stripe. */
const MARK = 'subscription'
const HOUR = 60 * 60_000
/** Checkout takes no trial that ends sooner. */
const SHORTEST_TRIAL = 49 * HOUR

const STATUS: Readonly<Record<string, SubscriptionStatus>> = {
  incomplete: 'agreed', incomplete_expired: 'ended', trialing: 'trial', active: 'active', past_due: 'late', unpaid: 'stopped', paused: 'stopped', canceled: 'ended',
}

const INVOICE_EVENTS = new Set(['invoice.paid', 'invoice.payment_succeeded', 'invoice.payment_failed', 'invoice.payment_action_required', 'invoice.voided', 'invoice.marked_uncollectible'])

const idOf = (value: string | { id: string } | null | undefined): string | undefined => (typeof value === 'string' ? value : value?.id)
const at = (seconds: number) => new Date(seconds * 1000)
const keyOf = (metadata: Stripe.Metadata | null | undefined) => (metadata?.openprim === MARK ? metadata.subscription : undefined)
/** A webhook has the fields of its own API version. Older ones have the subscription at the top. */
type AnyInvoice = Stripe.Invoice & { subscription?: string | { id: string } | null; subscription_details?: { metadata?: Stripe.Metadata | null } | null }
/** The invoice has a copy of the subscription's metadata, so an invoice of another app needs no question to Stripe. */
function newsOfInvoice(invoice: AnyInvoice): SubscriptionNews | undefined {
  const details = invoice.parent?.subscription_details
  const providerRef = idOf(details?.subscription) ?? idOf(invoice.subscription)
  const metadata = details?.metadata ?? invoice.subscription_details?.metadata
  return providerRef ? { providerRef, key: metadata ? keyOf(metadata) ?? null : undefined } : undefined
}

/** Subscriptions at Stripe. The buyer agrees on Stripe's own page, which also asks for the card, the bank's confirmation and the tax. */
export function stripeSubscriptions(secretKey: string, options: StripeSubscriptionOptions): SubscriptionProvider {
  if (typeof secretKey !== 'string' || !secretKey.trim()) throw new InvalidRequestError('stripeSubscriptions needs your Stripe secret key', { field: 'secretKey' })
  const client = options.stripe ?? new Stripe(secretKey, { apiVersion: (options.apiVersion ?? DEFAULT_API_VERSION) as never })
  const live = isLiveKey(secretKey)
  const { priceOf, planOf } = planPrices(options.plans)

  /** Somebody can add other things to a subscription in the dashboard. */
  function itemOf({ id, items }: Stripe.Subscription): Stripe.SubscriptionItem {
    const item = items.data.find(({ price }) => planOf(price.id) !== undefined) ?? items.data[0]
    if (!item) throw new Error(`Stripe subscription ${id} has no price`)
    return item
  }

  async function readStart(startRef: string): Promise<StartReading> {
    const session = await client.checkout.sessions.retrieve(startRef)
    const providerRef = idOf(session.subscription)
    if (session.status === 'complete' && providerRef) return { kind: 'agreed', providerRef }
    return session.status === 'open' && session.url ? { kind: 'open', url: session.url } : { kind: 'gone' }
  }

  /** Undefined for one that moved no money. */
  async function readPayment(paymentRef: string, current: boolean, paidAt: number | null | undefined): Promise<SubscriptionPayment | undefined> {
    const intent = await client.paymentIntents.retrieve(paymentRef, { expand: ['latest_charge.refunds'] })
    const charge = typeof intent.latest_charge === 'string' ? null : intent.latest_charge
    if (!intent.amount_received) return undefined
    const list = charge?.refunds && !charge.refunds.has_more ? charge.refunds.data : (await client.refunds.list({ payment_intent: paymentRef, limit: 100 })).data
    const currency = intent.currency.toUpperCase()
    const refunds = list.flatMap((refund): SubscriptionRefund[] => {
      const failed = refund.status === 'failed' || refund.status === 'canceled'
      if (refund.status !== 'succeeded' && !failed) return []
      const requestKey = refund.metadata?.platformRefundKey
      return [{ refundRef: refund.id, amount: fromStripeAmount(refund.amount, refund.currency), at: at(refund.created), failed, ...(requestKey ? { requestKey } : {}) }]
    })
    const amount = fromStripeAmount(intent.amount_received, intent.currency)
    const back = refunds.reduce((sum, refund) => (refund.failed ? sum : sum + refund.amount), 0n)
    return { paymentRef, amount, currency, paidAt: at(paidAt ?? charge?.created ?? intent.created), current, refunded: back >= amount, refunds }
  }

  /** Where Stripe says "active" on purpose before the money is there: an invoice with some days to pay it, a pause for free, a bank debit. */
  async function countsAsPaid({ collection_method, pause_collection }: Stripe.Subscription, open: Stripe.Invoice | undefined): Promise<boolean> {
    if (collection_method === 'send_invoice' || pause_collection?.behavior === 'void' || pause_collection?.behavior === 'mark_uncollectible') return true
    const intent = open?.payments?.data.flatMap(({ status, payment }) => (status === 'open' ? idOf(payment.payment_intent) ?? [] : []))[0]
    return intent !== undefined && (await client.paymentIntents.retrieve(intent)).status === 'processing'
  }

  async function read(providerRef: string, news?: SubscriptionNews): Promise<SubscriptionReading> {
    const subscription = await client.subscriptions.retrieve(providerRef)
    const list = (only: Stripe.InvoiceListParams = {}) => client.invoices.list({ subscription: providerRef, limit: 12, expand: ['data.payments'], ...only })
    const { data: invoices, has_more: more } = await list()
    const item = itemOf(subscription)
    let paid = paidInvoices(invoices, item)
    // Nothing on the first page was paid, as after a year of unpaid months.
    if (more && !paid.some(paysPeriod)) paid = paidInvoices((await list({ status: 'paid' })).data, item)
    // The newest one, because an earlier one can have paid for a longer time, such as a year before a change to a month.
    const lastEnd = paid.find(paysPeriod)?.end ?? 0

    // The whole period that was paid last, and some payments before it, whose refunds belong in the books, too.
    const lastPeriod = paid.filter(({ end }) => end === lastEnd)
    const current = new Set(lastPeriod.flatMap(({ payments }) => payments.map(({ ref }) => ref)))
    const all = paid.flatMap(({ payments }) => payments)
    const paidAt = new Map(all.map(({ ref, paidAt }) => [ref, paidAt]))
    const wanted = new Set([...current, ...all.map(({ ref }) => ref).slice(0, 3), ...(news?.paymentRef ? [news.paymentRef] : [])])
    const payments = (await Promise.all([...wanted].map((ref) => readPayment(ref, current.has(ref), paidAt.get(ref))))).flatMap((payment) => payment ?? [])

    let status = STATUS[subscription.status]
    if (!status) throw new Error(`Stripe subscription ${providerRef} has the unknown status ${subscription.status}`)
    const open = invoices.find((invoice) => invoice.status === 'open' && invoice.amount_remaining > 0)
    // A bank debit takes days, and Stripe says "active" from the first one on.
    if (status === 'active' && open?.billing_reason === 'subscription_create') status = 'agreed'

    // A month that you gave away: Stripe says "active", also after the pause has ended.
    const forgiven = invoices.some((invoice) =>
      invoice.billing_reason === 'subscription_cycle' && (invoice.status === 'void' || invoice.status === 'uncollectible') && endOf(invoice, item) === item.current_period_end)
    const counts = status === 'active' && lastEnd < item.current_period_end && (forgiven || await countsAsPaid(subscription, open))
    const end = counts ? item.current_period_end : periodPaid(subscription, item, status, lastEnd)
    const endsAt = subscription.cancel_at ?? (subscription.cancel_at_period_end ? item.current_period_end : null)
    return {
      providerRef, status,
      key: keyOf(subscription.metadata),
      priceRef: item.price.id,
      seats: item.quantity ?? 1,
      paidUntil: end === undefined ? undefined : at(end),
      endsAt: endsAt === null ? undefined : at(endsAt),
      canceled: endsAt !== null && endsAt <= item.current_period_end,
      customerRef: idOf(subscription.customer),
      payments,
      paidOtherwise: lastPeriod.some(({ total, payments }) => total > payments.reduce((sum, { amount }) => sum + amount, 0)),
      payUrl: open?.hosted_invoice_url ?? undefined,
    }
  }

  return {
    provider: 'stripe',
    changeIsPaid: 'at_once',
    priceOf,
    planOf,

    async start({ key, owner, priceRef, seats, trialDays, firstPaymentAt, customerRef, email, returnUrl, cancelUrl }) {
      const { subscription_data: data, metadata, customer_update, ...checkout } = options.checkout ?? {}
      // Only for a customer that Stripe has already. Without it, Stripe refuses the page when it has to ask for the address or the name.
      const update: Stripe.Checkout.SessionCreateParams.CustomerUpdate = {
        ...(checkout.automatic_tax?.enabled ? { address: 'auto' as const } : {}), ...(checkout.tax_id_collection?.enabled ? { name: 'auto' as const } : {}), ...customer_update,
      }
      const mark = { openprim: MARK, subscription: key }
      const rest = firstPaymentAt && firstPaymentAt.getTime() - Date.now() > SHORTEST_TRIAL ? { trial_end: Math.floor(firstPaymentAt.getTime() / 1000) } : undefined
      const create = (customer: Stripe.Checkout.SessionCreateParams, idempotencyKey: string) => client.checkout.sessions.create({
        ...checkout,
        mode: 'subscription',
        line_items: [{ price: priceRef, quantity: seats }],
        success_url: returnUrl,
        cancel_url: cancelUrl,
        metadata: { ...metadata, ...mark },
        subscription_data: { ...data, ...(rest ?? (trialDays ? { trial_period_days: trialDays } : {})), metadata: { ...data?.metadata, ...mark, owner: owner.slice(0, 500) } },
        ...customer,
      }, { idempotencyKey })

      const byEmail = email ? { customer_email: email } : {}
      const again = Object.keys(update).length > 0 ? { customer: customerRef, customer_update: update } : { customer: customerRef }
      const session = await create(customerRef ? again : byEmail, `subscription:${key}`).catch((error: unknown) => {
        const { code, param } = (error ?? {}) as { code?: unknown; param?: unknown }
        // Somebody deleted the customer in the dashboard.
        if (customerRef && code === 'resource_missing' && param === 'customer') return create(byEmail, `subscription:${key}:new`)
        throw error
      })
      if (!session.url) throw new Error(`Stripe gave no page for ${session.id}`)
      return { startRef: session.id, url: session.url }
    },

    readStart,

    async closeStart(startRef) {
      try {
        await client.checkout.sessions.expire(startRef)
        return { kind: 'gone' }
      } catch {
        // It is over already, or the buyer was faster.
        return readStart(startRef)
      }
    },

    read,

    async change({ providerRef, priceRef, seats }) {
      const item = itemOf(await client.subscriptions.retrieve(providerRef))
      const update = (payment_behavior: Stripe.SubscriptionUpdateParams.PaymentBehavior) => client.subscriptions.update(providerRef, {
        items: [{ id: item.id, price: priceRef, quantity: seats }],
        // The difference is paid now. What is left of a more expensive plan is taken off the next invoices.
        proration_behavior: 'always_invoice',
        payment_behavior,
        expand: ['latest_invoice'],
      })
      // The change counts only when it is paid. Stripe can't do that for a bank debit: there the change counts at once, and a debit
      // that bounces is a late payment.
      const subscription = await update('pending_if_incomplete').catch((error: unknown) => {
        const { type, param, message } = (error ?? {}) as { type?: unknown; param?: unknown; message?: unknown }
        if (type === 'StripeInvalidRequestError' && (param === 'payment_behavior' || String(message).includes('pending_if_incomplete'))) return update('allow_incomplete')
        throw error
      })
      if (!subscription.pending_update) return {}
      const invoice = subscription.latest_invoice
      const url = invoice && typeof invoice !== 'string' ? invoice.hosted_invoice_url : undefined
      if (!url) throw new Error(`Stripe wants a payment for the change of ${providerRef}, and gave no page for it`)
      return { url }
    },

    async end(providerRef) {
      try {
        await client.subscriptions.cancel(providerRef)
      } catch (error) {
        const { status } = await client.subscriptions.retrieve(providerRef)
        if (STATUS[status] !== 'ended') throw error
      }
    },

    async endLater(providerRef) {
      const { cancel_at_period_end, cancel_at } = await client.subscriptions.retrieve(providerRef)
      // A date that somebody chose in the dashboard, and that can be months away.
      if (cancel_at && !cancel_at_period_end) await client.subscriptions.update(providerRef, { cancel_at: '' })
      await client.subscriptions.update(providerRef, { cancel_at_period_end: true })
    },

    async resume(providerRef) {
      const { cancel_at_period_end, cancel_at } = await client.subscriptions.retrieve(providerRef)
      if (cancel_at_period_end) await client.subscriptions.update(providerRef, { cancel_at_period_end: false })
      else if (cancel_at) await client.subscriptions.update(providerRef, { cancel_at: '' })
    },

    async cardPage({ providerRef, returnUrl }) {
      const subscription = await client.subscriptions.retrieve(providerRef)
      const page: Stripe.BillingPortal.SessionCreateParams = { customer: idOf(subscription.customer)!, return_url: returnUrl }
      const card = idOf(subscription.default_payment_method)
      // Stripe's form changes the card of the customer, and one that is saved with the subscription would win. So move it there first.
      const moved = !card || await client.customers.update(page.customer!, { invoice_settings: { default_payment_method: card } })
        .then(() => client.subscriptions.update(providerRef, { default_payment_method: '' })).then(() => true, () => false)
      // On the start page of the portal, the buyer can change the card of one subscription.
      const { url } = await client.billingPortal.sessions.create(moved ? { ...page, flow_data: { type: 'payment_method_update' } } : page)
      return url
    },

    async newsOf(event) {
      if (event.kind !== 'other') return undefined
      const message = event.raw as Stripe.Event | null
      // Money of connected accounts isn't yours, and a test event says nothing about a real subscription.
      if (message?.object !== 'event' || message.account || (live !== undefined && message.livemode === !live)) return undefined

      if (message.type.startsWith('customer.subscription.')) {
        const subscription = message.data.object as Stripe.Subscription
        return { providerRef: subscription.id, key: keyOf(subscription.metadata) ?? null }
      }
      if (INVOICE_EVENTS.has(message.type)) {
        return newsOfInvoice(message.data.object as AnyInvoice)
      }
      if (message.type.startsWith('checkout.session.')) {
        const session = message.data.object as Stripe.Checkout.Session
        const providerRef = idOf(session.subscription)
        return providerRef ? { providerRef, key: keyOf(session.metadata) ?? null } : undefined
      }
      if (message.type === 'refund.created' || message.type === 'refund.updated' || message.type === 'refund.failed') {
        const refund = message.data.object as Stripe.Refund
        const paymentRef = idOf(refund.payment_intent)
        if (!paymentRef) return undefined
        const { data } = await client.invoicePayments.list({ payment: { type: 'payment_intent', payment_intent: paymentRef }, expand: ['data.invoice'] })
        for (const { invoice } of data) {
          const news = typeof invoice === 'string' || invoice.deleted ? undefined : newsOfInvoice(invoice)
          if (news) return { ...news, paymentRef, refundFailed: message.type === 'refund.failed' }
        }
      }
      return undefined
    },
  }
}

/** The end of what an invoice is for. Other things that somebody added to the subscription don't count. */
function endOf({ lines }: Stripe.Invoice, item: Stripe.SubscriptionItem): number {
  // What was given back for the rest of an old plan has a negative amount, and can end later than the new one.
  return Math.max(0, ...lines.data
    .filter(({ amount, parent }) => amount >= 0 && (parent?.subscription_item_details?.subscription_item ?? item.id) === item.id)
    .map(({ period }) => period.end))
}

function paidInvoices(invoices: readonly Stripe.Invoice[], item: Stripe.SubscriptionItem) {
  return invoices.filter(({ status }) => status === 'paid').map((invoice) => ({
    reason: invoice.billing_reason,
    end: endOf(invoice, item),
    total: invoice.total,
    payments: (invoice.payments?.data ?? []).flatMap(({ status, payment, amount_paid, status_transitions }) => {
      const ref = status === 'paid' ? idOf(payment.payment_intent) : undefined
      // A bank debit arrives days after it was started.
      return ref ? [{ ref, amount: amount_paid ?? 0, paidAt: status_transitions?.paid_at }] : []
    }),
  }))
}

const paysPeriod = ({ reason, end }: { reason: string | null; end: number }) => Boolean(reason?.startsWith('subscription')) && end > 0

/**
 * Stripe moves the period on when it writes the next invoice, and not when that one is paid. An hour or more is in between, also when the
 * payment works. So the last invoice that was paid counts.
 */
function periodPaid(subscription: Stripe.Subscription, item: Stripe.SubscriptionItem, status: SubscriptionStatus, lastEnd: number): number | undefined {
  if (status === 'agreed') return undefined
  if (status === 'trial') return item.current_period_end
  // Nothing was ever paid, as when the first bank debit came back. So there is no time that days of grace could follow.
  if (!lastEnd && (status === 'late' || status === 'stopped')) return undefined
  const end = Math.min(lastEnd || (status === 'active' ? item.current_period_end : item.current_period_start), item.current_period_end)
  return status === 'ended' ? Math.min(end, subscription.ended_at ?? end) : end
}
