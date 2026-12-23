import type Stripe from 'stripe'

/** Marks a PaymentIntent as a hold of `@openprim/billing/holds/stripe`. */
export const HOLD = { openprim: 'hold' } as const

/** Such a payment is not a settlement: its amount is what was captured, and `checkHold` tells it. */
export const isStripeHold = (intent: Stripe.PaymentIntent): boolean =>
  intent.capture_method === 'manual' && intent.metadata?.openprim === HOLD.openprim
