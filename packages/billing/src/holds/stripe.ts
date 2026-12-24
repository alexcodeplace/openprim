import Stripe from 'stripe'
import { InvalidRequestError } from '../errors.js'
import { money } from '../amount.js'
import { assertSameHold, type Hold, HoldConflictError, holdProvider, type HoldProvider } from '../holds.js'
import { fromStripeAmount, toStripeAmount } from '../stripe-amount.js'
import { DEFAULT_API_VERSION } from '../stripe-api-version.js'
import { HOLD, isStripeHold } from '../stripe-hold-mark.js'

/** Holds money on a card, or with another payment method that Stripe can reserve money with. */
export function stripeHolds(secretKey: string, options: { stripe?: Stripe; apiVersion?: string } = {}): HoldProvider {
  if (typeof secretKey !== 'string' || !secretKey.trim()) throw new InvalidRequestError('stripeHolds needs your Stripe secret key', { field: 'secretKey' })
  const client = options.stripe ?? new Stripe(secretKey, { apiVersion: (options.apiVersion ?? DEFAULT_API_VERSION) as never })

  return holdProvider<undefined>({
    async startHold({ chargeKey, amount, currency, metadata }) {
      const asked = toStripeAmount(amount, currency)
      let intent: Stripe.PaymentIntent
      try {
        // The key is the one that `charge` uses, so a charge and a hold can't both exist for it.
        intent = await client.paymentIntents.create({
          amount: asked, currency: currency.toLowerCase(), capture_method: 'manual', automatic_payment_methods: { enabled: true },
          metadata: { ...metadata, ...HOLD, chargeKey },
        }, { idempotencyKey: chargeKey })
      } catch (error) {
        if ((error as { type?: unknown } | null)?.type !== 'StripeIdempotencyError') throw error
        throw new HoldConflictError({ chargeKey, asked: money(amount, currency), found: 'another request' })
      }
      if (!intent.client_secret) throw new Error('Stripe PaymentIntent missing client_secret for client confirmation')
      return { providerRef: intent.id, clientSecret: intent.client_secret }
    },

    async read(ref) {
      const intent = await client.paymentIntents.retrieve(ref.providerRef, { expand: ['latest_charge'] })
      if (!isStripeHold(intent) || intent.metadata.chargeKey !== ref.chargeKey) {
        throw new InvalidRequestError(`${ref.providerRef} is not the hold of "${ref.chargeKey}"`, { field: 'providerRef' })
      }
      assertSameHold(ref, fromStripeAmount(intent.amount, intent.currency), intent.currency)
      return { hold: holdOf(intent), state: undefined }
    },

    async capture(ref, amount) {
      return holdOf(await client.paymentIntents.capture(ref.providerRef, { amount_to_capture: toStripeAmount(amount, ref.currency) }))
    },

    async release(ref) {
      return holdOf(await client.paymentIntents.cancel(ref.providerRef))
    },

    holdRefOf(event) {
      const { type, data } = (event.kind === 'other' ? event.raw ?? {} : {}) as Partial<Stripe.Event>
      if (!type?.startsWith('payment_intent.') || !data) return undefined
      const intent = data.object as Stripe.PaymentIntent
      return isStripeHold(intent) ? intent.id : undefined
    },
  })
}

function holdOf(intent: Stripe.PaymentIntent): Hold {
  switch (intent.status) {
    case 'succeeded':
      return { kind: 'captured', captureRef: intent.id, amount: fromStripeAmount(intent.amount_received, intent.currency), currency: intent.currency.toUpperCase() }
    case 'canceled':
      return { kind: 'released' }
    case 'requires_capture': {
      const { latest_charge: charge } = intent
      const paidWith = charge && typeof charge !== 'string' ? charge.payment_method_details : null
      const details = paidWith?.[paidWith.type as 'card'] as { capture_before?: number } | undefined
      const end = details?.capture_before ? new Date(details.capture_before * 1000) : undefined
      return { kind: 'held', ...(end ? { safeUntil: end, endsAt: end } : {}) }
    }
    case 'processing':
      return { kind: 'pending' }
    default:
      if (!intent.client_secret) throw new Error('Stripe PaymentIntent missing client_secret for client confirmation')
      return { kind: 'waiting', clientSecret: intent.client_secret }
  }
}
