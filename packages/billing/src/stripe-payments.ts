import type Stripe from 'stripe'
import { ChargeConflictError, InvalidRequestError, RefundFailedError } from './errors.js'
import { idempotencyKey, type RefundResult } from './index.js'
import { fromStripeAmount, toStripeAmount } from './stripe-amount.js'
import { isStripeHold } from './stripe-hold-mark.js'
import { paymentIntentIdentifier } from './stripe-refund-input.js'

/** A payment that `charge` started. Keep its `providerRef` with your order. When you pass the amount too, another one is an error. */
export type StripeChargeRef = { chargeKey: string; providerRef: string; amount?: bigint; currency?: string }

/** `refundKey` is the key the refund was asked for with. A refund from Stripe's dashboard has none. */
export type StripeListedRefund = { id: string; status: string; amount: bigint; currency: string; refundKey?: string }

type Named = { chargeKey: string; providerRef: string }
type Paid = Named & { amount: bigint; currency: string; refunds?: StripeListedRefund[] }

export type StripeChargeReading =
  /** The buyer paid. `refundedAmount` is there when a part of it went back since. */
  | ({ kind: 'settled'; refundedAmount?: bigint } & Paid)
  /** The buyer paid and got all of it back. */
  | ({ kind: 'refunded' } & Paid)
  /** The buyer is done, and the money comes later or not at all: a bank debit, or a voucher that is paid in a shop. */
  | ({ kind: 'pending' } & Named)
  /** The buyer has to pay, or to try again. Give `clientSecret` to Stripe's form. */
  | ({ kind: 'requires_client_action'; clientSecret: string } & Named)
  /** Nobody can pay it any more. */
  | ({ kind: 'cancelled' } & Named)

/** `providerChargeId` is the payment, from your own order. With `chargeKey`, a payment of another charge is refused. */
export type StripePaymentRefund = { refundKey: string; providerChargeId: string; amount: bigint; currency: string; chargeKey?: string; refundId?: string }

/** With these the buyer has a voucher, an account number or a small deposit to check, and is done with the form. */
const BUYER_IS_DONE = new Set([
  'boleto_display_details', 'display_bank_transfer_instructions', 'konbini_display_details', 'multibanco_display_details',
  'oxxo_display_details', 'verify_with_microdeposits',
])

export async function readCharge(client: Stripe, ref: StripeChargeRef): Promise<StripeChargeReading> {
  return readingOf(client, await client.paymentIntents.retrieve(paymentIntentIdentifier(ref.providerRef, 'providerRef')), ref)
}

export async function cancelCharge(client: Stripe, ref: StripeChargeRef): Promise<StripeChargeReading> {
  const now = await readCharge(client, ref)
  if (now.kind !== 'requires_client_action') return now
  try {
    return await readingOf(client, await client.paymentIntents.cancel(ref.providerRef), ref)
  } catch (error) {
    // The buyer may have been faster, or the answer got lost. So see what is true now.
    const then = await readCharge(client, ref).catch(() => { throw error })
    if (then.kind === 'requires_client_action') throw error
    return then
  }
}

async function readingOf(client: Stripe, intent: Stripe.PaymentIntent, { chargeKey, providerRef, amount, currency }: StripeChargeRef): Promise<StripeChargeReading> {
  if (intent.id !== providerRef || intent.metadata?.chargeKey !== chargeKey) {
    throw new InvalidRequestError(`${providerRef} is not the payment of "${chargeKey}"`, { field: 'providerRef' })
  }
  if (isStripeHold(intent)) throw new InvalidRequestError(`${providerRef} is a hold. Read it with checkHold`, { field: 'providerRef' })
  const found = intent.currency.toUpperCase(), asked = fromStripeAmount(intent.amount, found)
  if ((amount !== undefined && amount !== asked) || (currency !== undefined && currency.toUpperCase() !== found)) {
    throw new ChargeConflictError({ chargeKey, amount: asked, currency: found })
  }
  const named = { chargeKey, providerRef }
  switch (intent.status) {
    case 'succeeded': {
      const refunds = await listRefunds(client, providerRef)
      const paid = { ...named, amount: fromStripeAmount(intent.amount_received, found), currency: found, ...(refunds.length > 0 ? { refunds } : {}) }
      const back = refunds.reduce((sum, refund) => refund.status === 'succeeded' ? sum + refund.amount : sum, 0n)
      if (back >= paid.amount) return { kind: 'refunded', ...paid }
      return { kind: 'settled', ...paid, ...(back > 0n ? { refundedAmount: back } : {}) }
    }
    case 'canceled':
      return { kind: 'cancelled', ...named }
    case 'processing':
    case 'requires_capture':
      return { kind: 'pending', ...named }
    case 'requires_action':
      if (BUYER_IS_DONE.has(intent.next_action?.type ?? '')) return { kind: 'pending', ...named }
  }
  if (!intent.client_secret) throw new Error(`Stripe does not tell the client_secret of ${providerRef}`)
  return { kind: 'requires_client_action', ...named, clientSecret: intent.client_secret }
}

async function listRefunds(client: Stripe, paymentIntentId: string): Promise<StripeListedRefund[]> {
  const refunds: StripeListedRefund[] = []
  for (let after: string | undefined; ;) {
    const { data, has_more: more } = await client.refunds.list({ payment_intent: paymentIntentId, limit: 100, ...(after ? { starting_after: after } : {}) })
    for (const { id, status, amount, currency, metadata } of data) {
      const refundKey = metadata?.platformRefundKey
      refunds.push({ id, status: status ?? '', amount: fromStripeAmount(amount, currency), currency: currency.toUpperCase(), ...(refundKey ? { refundKey } : {}) })
    }
    after = data.at(-1)?.id
    if (!more || !after) return refunds
  }
}

/** Refunds the payment that the request names, once per `refundKey`. */
export async function refundPayment(
  client: Stripe,
  { chargeKey, refundKey, providerChargeId, amount, currency }: Required<Omit<StripePaymentRefund, 'refundId'>>,
  routing: 'legacy-connect' | 'platform' | undefined,
): Promise<RefundResult> {
  const payment = await client.paymentIntents.retrieve(providerChargeId)
  const saved = payment.metadata?.chargeKey
  // `executeRefund` has only the payment's ID, and passes it as the charge key.
  if (payment.id !== providerChargeId || (chargeKey !== providerChargeId && chargeKey !== saved)) {
    throw new InvalidRequestError(`${providerChargeId} is not the payment of "${chargeKey}"`, { field: 'providerChargeId' })
  }
  if (payment.currency.toUpperCase() !== currency) {
    throw new InvalidRequestError(`${providerChargeId} was paid in ${payment.currency.toUpperCase()}, and not in ${currency}`, { field: 'currency' })
  }
  // Stripe forgets a key after a day. A later try must find the first refund and not send the money again.
  const known = (await listRefunds(client, providerChargeId)).find((refund) => refund.refundKey === refundKey)
  if (known && known.amount !== amount) {
    throw new InvalidRequestError(`"${refundKey}" belongs to a refund of ${known.amount} ${known.currency} already`, { field: 'refundKey' })
  }
  // A seller gives their share back when the payment gave them one.
  const shares = routing === 'platform' ? {} : {
    ...(routing === 'legacy-connect' || payment.transfer_data ? { reverse_transfer: true } : {}),
    ...(routing === 'legacy-connect' || payment.application_fee_amount ? { refund_application_fee: true } : {}),
  }
  const refund = known ?? readRefund(await client.refunds.create(
    { payment_intent: providerChargeId, amount: toStripeAmount(amount, currency), ...shares, metadata: { platformRefundKey: refundKey } }, { idempotencyKey: refundKey }))
  return refundResult(refund, { chargeKey, savedKey: saved || chargeKey, providerChargeId, amount })
}

/** The refund in Stripe's answer, with our amount. Stripe can leave out both, and then the caller knows what was asked for. */
export const readRefund = ({ id, status, amount, currency }: Stripe.Refund): { id: string; status: string | null; amount: bigint | null; currency: string | null } =>
  ({ id, status, amount: typeof amount !== 'number' || !currency ? null : fromStripeAmount(amount, currency), currency })

/** The money moved only on `succeeded`. A status that Stripe adds later may still move it, so that one stays pending. */
export function refundResult(
  refund: { id: string; status: string | null; amount: bigint | null; currency: string | null },
  { chargeKey, savedKey, providerChargeId, amount }: { chargeKey: string; savedKey: string; providerChargeId: string; amount: bigint },
): RefundResult {
  if (refund.status === 'failed' || refund.status === 'canceled') {
    throw new RefundFailedError({ chargeKey, providerRef: refund.id, status: refund.status })
  }
  if (refund.status !== 'succeeded') return { kind: 'pending' }
  if (!refund.currency) throw new Error('Stripe refund response missing currency')
  return {
    kind: 'refunded', refundKey: idempotencyKey(['refund', savedKey, refund.id]), chargeKey, providerRef: refund.id,
    amount: refund.amount ?? amount, currency: refund.currency.toUpperCase(), providerChargeId,
  }
}
