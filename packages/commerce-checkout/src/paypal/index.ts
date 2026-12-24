import { isChargeFailedError } from '@openprim/billing'
import {
  paypalCaptureId, paypalEventRefund, type PaypalListedRefund, paypalOrderId, type PaypalProvider, paypalRefundReference, type PaypalWebhookEvent,
} from '@openprim/billing/paypal'
import type { PaymentsDbSchema } from '../payments-schema.js'
import { type About, type Gateway, providerCheckout, type ProviderCheckoutSetup, type Reading } from '../provider-checkout.js'

export { checkoutPayment, paymentsDbSchema, type PaymentsDbSchema, paymentsSchema, pushPaymentsSchema } from '../payments-schema.js'
export type { CheckoutPaymentState } from '../provider-checkout.js'

export type PaypalCheckoutSetup<S extends PaymentsDbSchema = PaymentsDbSchema> = ProviderCheckoutSetup<S, PaypalProvider> & {
  /** Your page that PayPal sends the buyer back to. It gets `?order=` with the order's ID. */
  returnUrl: string
  /** Your page for a buyer who doesn't pay. */
  cancelUrl: string
}

/** Takes PayPal payments for the orders of this package. `stripeCheckout` has the same calls. */
export function paypalCheckout<S extends PaymentsDbSchema>(setup: PaypalCheckoutSetup<S>) {
  const { payments, cancelUrl } = setup
  const returnUrl = new URL(setup.returnUrl)
  const gateway: Gateway = {
    provider: 'paypal', name: 'PayPal', disputes: "PayPal's Resolution Center", paysHere: false,
    payments: {
      refund: (request) => payments.refund(request), reconcileRefund: (request) => payments.reconcileRefund(request),
      checkAmount: (amount, currency) => payments.checkAmount?.(amount, currency),
    },
    async charge(request, orderId) {
      const back = new URL(returnUrl)
      back.searchParams.set('order', orderId)
      const ask = () => payments.charge({ ...request, paypal: { returnUrl: back.href, cancelUrl } })
      // The same key gets the same PayPal order, so a lost answer can be asked for again.
      const result = await ask().catch(ask)
      if (result.kind !== 'requires_client_action') throw new Error(`PayPal did not ask the buyer of order ${orderId} for an approval`)
      return { paymentId: result.providerRef, clientSecret: result.clientSecret }
    },
    // Only an order that waits for its money gets it. For any other one, see whether it came.
    read: (payment, wanted) => (wanted ? payments.captureOrder(payment) : payments.readCapture(payment)).catch((error: unknown): Reading => {
      if (isChargeFailedError(error)) return { kind: 'failed' }
      throw error
    }),
    // The money comes only when we take it, and for an order that has ended we don't.
    giveUp: async () => ({ kind: 'failed' }),
    async refund(request) {
      const sent = await payments.refund(request)
      if (sent.kind !== 'refunded') return null
      return { id: sent.providerRef, status: 'COMPLETED', amount: sent.amount, currency: sent.currency, reference: await paypalRefundReference(request.refundKey) }
    },
    reference: paypalRefundReference,
    async parse(raw, headers) {
      const event = await payments.parseWebhook(raw, headers)
      // The payment of a subscription is not from this checkout, so it is not booked here.
      return { eventId: event.eventId, about: event.kind === 'other' ? aboutOf(event) : null }
    },
  }
  return providerCheckout(setup, gateway)
}

function aboutOf(event: Parameters<typeof paypalOrderId>[0] & { raw: unknown }): About {
  const { event_type: type } = (event.raw ?? {}) as PaypalWebhookEvent
  let made: PaypalListedRefund | null = null
  try {
    // The event brings the refund along, because PayPal's order may not list it yet.
    made = paypalEventRefund(event)
  } catch {
    /* PayPal's order has it, or the next delivery finds it there */
  }
  return {
    paymentId: paypalOrderId(event) ?? undefined,
    captureId: paypalCaptureId(event) ?? undefined,
    ...(made ? { made } : {}),
    reversed: type === 'PAYMENT.CAPTURE.REVERSED',
    needsMoney: type === 'PAYMENT.CAPTURE.COMPLETED' || (type === 'PAYMENT.CAPTURE.REFUNDED' && !made),
  }
}
