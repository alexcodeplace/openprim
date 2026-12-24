import type { ProviderEvent } from '@openprim/billing'
import type { StripeChargeReading, StripeProvider } from '@openprim/billing/stripe'
import type { PaymentsDbSchema } from '../payments-schema.js'
import { type About, type Gateway, type ListedRefund, providerCheckout, type ProviderCheckoutSetup, type Reading } from '../provider-checkout.js'

export { checkoutPayment, paymentsDbSchema, type PaymentsDbSchema, paymentsSchema, pushPaymentsSchema } from '../payments-schema.js'
export type { CheckoutPaymentState } from '../provider-checkout.js'

export type StripeCheckoutSetup<S extends PaymentsDbSchema = PaymentsDbSchema> = ProviderCheckoutSetup<S, StripeProvider>

/** Takes Stripe payments for the orders of this package. `paypalCheckout` has the same calls. */
export function stripeCheckout<S extends PaymentsDbSchema>(setup: StripeCheckoutSetup<S>) {
  const { payments } = setup
  const gateway: Gateway = {
    provider: 'stripe', name: 'Stripe', disputes: "Stripe's dashboard", paysHere: true,
    payments: {
      refund: (request) => payments.refund(request), reconcileRefund: (request) => payments.reconcileRefund(request),
      checkAmount: (amount, currency) => payments.checkAmount?.(amount, currency),
    },
    async charge(request, orderId) {
      const ask = () => payments.charge(request)
      // The same key gets the same payment, so a lost answer can be asked for again.
      const result = await ask().catch(ask)
      if (result.kind !== 'requires_client_action') throw new Error(`Stripe did not ask the buyer of order ${orderId} to pay`)
      return { paymentId: result.providerRef, clientSecret: result.clientSecret }
    },
    // The buyer pays in Stripe's form without asking us, so a payment has to end when its order doesn't wait for it.
    read: async (payment, wanted) => readingOf(await (wanted ? payments.readCharge(payment) : payments.cancelCharge(payment))),
    giveUp: async (payment) => readingOf(await payments.cancelCharge(payment)),
    async refund(request) {
      const sent = await payments.refund(request)
      if (sent.kind !== 'refunded') return null
      return { id: sent.providerRef, status: 'COMPLETED', amount: sent.amount, currency: sent.currency, reference: request.refundKey }
    },
    reference: (refundKey) => refundKey,
    async parse(raw, headers) {
      const event = await payments.parseWebhook(raw, headers)
      return { eventId: event.eventId, about: aboutOf(event) }
    },
  }
  return providerCheckout(setup, gateway)
}

const FINAL: Record<string, string> = { succeeded: 'COMPLETED', failed: 'FAILED', canceled: 'CANCELLED' }

function readingOf(now: StripeChargeReading): Reading {
  if (now.kind === 'cancelled') return { kind: 'failed' }
  if (now.kind !== 'settled' && now.kind !== 'refunded') return now
  const { refunds = [], ...money } = now
  return { ...money, refunds: refunds.map(({ status, refundKey, ...refund }): ListedRefund => ({
    ...refund, status: FINAL[status] ?? 'PENDING', ...(refundKey ? { reference: refundKey } : {}),
  })) }
}

type StripeObject = { id?: string; payment_intent?: string | { id: string } | null }

function aboutOf(event: ProviderEvent): About | null {
  switch (event.kind) {
    case 'settlement':
      return { paymentId: event.providerRef, needsMoney: true }
    case 'payment_failed':
      return { paymentId: event.providerRef, over: event.onItsWay }
    case 'refund':
    case 'refund_failed':
      return { paymentId: event.providerChargeId }
  }
  const { type = '', account, data } = (event.raw ?? {}) as { type?: string; account?: string; data?: { object?: StripeObject } }
  const object = data?.object
  // Money of a connected account is not yours.
  if (!object || account) return null
  if (type.startsWith('payment_intent.')) return object.id ? { paymentId: object.id } : null
  if (!type.startsWith('refund.') && !type.startsWith('charge.dispute.')) return null
  const payment = object.payment_intent
  const paymentId = typeof payment === 'string' ? payment : payment?.id
  return paymentId ? { paymentId, reversed: type === 'charge.dispute.funds_withdrawn' } : null
}
