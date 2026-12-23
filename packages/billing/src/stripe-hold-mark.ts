import type Stripe from 'stripe'

/** Marks a PaymentIntent as a hold of `@openprim/billing/holds/stripe`. */
export const HOLD = { openprim: 'hold' } as const

/** Such a payment is not a settlement: its amount is what was captured, and `checkHold` tells it. */
export const isStripeHold = (intent: Stripe.PaymentIntent): boolean =>
  intent.capture_method === 'manual' && intent.metadata?.openprim === HOLD.openprim

/**
 * Stripe reports money of a hold that nobody took as a refund, too. You never had that money, so it is no refund for the books: the
 * payment is not captured, or your balance has no entry for it.
 */
export const isReleasedHold = (intent: Stripe.PaymentIntent, refund: Stripe.Refund): boolean =>
  isStripeHold(intent) && (intent.status !== 'succeeded' || refund.balance_transaction === null)
