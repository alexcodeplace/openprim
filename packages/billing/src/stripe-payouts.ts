import type Stripe from 'stripe'
import { assertPayoutRequest, PayoutError, type PayoutOutcome, type PayoutProvider, payoutRequestKey, type PayoutRequest } from './payouts.js'
import { toStripeAmount } from './stripe-amount.js'

/** Stripe refused before it did anything. After every other error the transfer may have gone out. */
const REFUSED = new Set(['StripeInvalidRequestError', 'StripePermissionError', 'StripeAuthenticationError'])

function amountOf(request: PayoutRequest): number {
  try {
    return toStripeAmount(request.amountMinor, request.currency)
  } catch {
    throw new PayoutError('PAYOUT_INVALID_INPUT')
  }
}

function checkPayout(request: PayoutRequest): void {
  assertPayoutRequest(request)
  if (request.recipient.kind !== 'account' || !/^acct_[A-Za-z0-9]+$/.test(request.recipient.id)) throw new PayoutError('PAYOUT_UNSUPPORTED_RECIPIENT')
  amountOf(request)
}

/** What became of a transfer. One that was made for something else is an error, so that nobody books it for this payout. */
function outcome(transfer: Stripe.Transfer, request: PayoutRequest): PayoutOutcome {
  const destination = typeof transfer.destination === 'string' ? transfer.destination : transfer.destination?.id
  const payoutId = transfer.metadata?.payoutId
  if (transfer.amount !== amountOf(request) || transfer.currency.toUpperCase() !== request.currency || destination !== request.recipient.id
    || (payoutId !== undefined && payoutId !== request.payoutId)) throw new PayoutError('PAYOUT_INVALID_RESPONSE')
  if (transfer.reversed) return { status: 'failed', providerRef: transfer.id, code: 'STRIPE_TRANSFER_REVERSED' }
  return { status: 'paid', providerRef: transfer.id }
}

/** Moves money from your Stripe balance to the connected account of a partner. Stripe sends it on to their bank. */
export function stripePayouts(client: Stripe): Required<Omit<PayoutProvider, 'provider'>> {
  return {
    checkPayout,
    async submitPayout(request) {
      checkPayout(request)
      const key = payoutRequestKey(request.payoutId)
      try {
        const transfer = await client.transfers.create({
          amount: amountOf(request), currency: request.currency.toLowerCase(), destination: request.recipient.id,
          transfer_group: key, metadata: { payoutId: request.payoutId },
        }, { idempotencyKey: key })
        return outcome(transfer, request)
      } catch (error) {
        const { type, code } = (error ?? {}) as { type?: unknown; code?: unknown }
        // The first request with this key is still running, and may move the money.
        if (typeof type !== 'string' || !REFUSED.has(type) || code === 'idempotency_key_in_use') return { status: 'unknown', code: 'STRIPE_TRANSFER_UNCERTAIN' }
        return { status: 'failed', code: `STRIPE_${typeof code === 'string' ? code.toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 80) : 'REFUSED'}` }
      }
    },
    async readPayout(request, providerRef) {
      checkPayout(request)
      return outcome(await client.transfers.retrieve(providerRef), request)
    },
    async findPayout(request) {
      checkPayout(request)
      const { data: [transfer, another] } = await client.transfers.list({ transfer_group: payoutRequestKey(request.payoutId), limit: 2 })
      if (another) return { status: 'unknown', code: 'STRIPE_TRANSFER_AMBIGUOUS' }
      return transfer ? outcome(transfer, request) : null
    },
  }
}
