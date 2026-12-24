// Stripe counts the króna and the Ugandan shilling with two decimals that they don't have. We don't, in none of our calls.
import type Stripe from 'stripe'
import { describe, expect, it, vi } from 'vitest'
import { stripeHolds } from './holds/stripe.js'
import { stripeSaved } from './saved/stripe.js'
import { fromStripeAmount, toStripeAmount } from './stripe-amount.js'
import { classifyStripeEvent, stripe, type StripeChargeRequest } from './stripe.js'

type Intent = { id: string; status: string; amount: number; amount_received: number; currency: string; metadata: Record<string, string> } & Record<string, unknown>
type Refund = { id: string; status: string; amount: number; currency: string; payment_intent: string; metadata: Record<string, string> }

/** A Stripe that keeps one payment and what is sent to it. */
function shop() {
  let intent: Intent | undefined
  const refunds: Refund[] = [], sent: unknown[] = []
  const take = (amount: number) => Object.assign(intent!, { status: 'succeeded', amount_received: amount })
  const client = {
    paymentMethods: { retrieve: async (id: string) => ({ id, type: 'card', customer: 'cus_1', card: { brand: 'visa', last4: '4242' } }) },
    paymentIntents: {
      create: async (body: { amount: number; currency: string; metadata: Record<string, string> }) => {
        sent.push(body.amount, ...('application_fee_amount' in body ? [body.application_fee_amount] : []))
        const status = 'payment_method' in body ? 'requires_confirmation' : 'requires_payment_method'
        intent = { id: 'pi_1', status, amount_received: 0, client_secret: 'pi_1_secret', latest_charge: null, ...body }
        return { ...intent }
      },
      retrieve: async () => ({ ...intent! }),
      confirm: async () => ({ ...take(intent!.amount) }),
      capture: async (_id: string, { amount_to_capture: amount }: { amount_to_capture: number }) => { sent.push(amount); return { ...take(amount) } },
    },
    refunds: {
      list: async () => ({ data: refunds, has_more: false }),
      create: async ({ payment_intent, amount, metadata }: Pick<Refund, 'payment_intent' | 'amount' | 'metadata'>) => {
        sent.push(amount)
        const refund = { id: `re_${refunds.length + 1}`, status: 'succeeded', amount, currency: intent!.currency, payment_intent, metadata }
        refunds.push(refund)
        return refund
      },
    },
  } as unknown as Stripe
  const payments = stripe({ secretKey: 'sk_test_1', webhookSecret: 'whsec_1', stripe: client, authorizeConnectSplit: async () => true })
  const event = (type: string, object: unknown) => classifyStripeEvent({ id: 'evt_1', type, data: { object } } as Stripe.Event, client)
  return {
    client, payments, sent, refunds, pay: () => take(intent!.amount),
    paid: () => event('payment_intent.succeeded', intent), refunded: () => event('refund.updated', refunds.at(-1)),
  }
}

describe.each([
  ['ISK', 5000n, 500_000, 2000n, 200_000],
  ['UGX', 5000n, 500_000, 2000n, 200_000],
  ['JPY', 5000n, 5000, 2000n, 2000],
  ['KWD', 5000n, 5000, 2000n, 2000],
  ['EUR', 5000n, 5000, 2000n, 2000],
])('%s', (currency, amount, atStripe, part, partAtStripe) => {
  const request = { chargeKey: 'order-1', amount, currency }
  const ref = { ...request, providerRef: 'pi_1' }

  it('is charged, read, reported and refunded with our amounts', async () => {
    const { payments, sent, pay, paid, refunded } = shop()
    await payments.charge({ ...request, stripe: { connectDestination: 'acct_1', applicationFeeAmount: part } } as StripeChargeRequest)
    expect(sent.splice(0)).toEqual([atStripe, partAtStripe])

    pay()
    await expect(payments.readCharge(ref)).resolves.toMatchObject({ kind: 'settled', amount, currency })
    await expect(paid()).resolves.toMatchObject({ kind: 'settlement', amount, currency })

    const refund = { refundKey: 'refund-1', providerChargeId: 'pi_1', amount: part, currency }
    await expect(payments.refund(refund)).resolves.toMatchObject({ kind: 'refunded', amount: part, currency })
    await expect(payments.refund(refund)).resolves.toMatchObject({ kind: 'refunded', amount: part })
    expect(sent).toEqual([partAtStripe])
    await expect(refunded()).resolves.toMatchObject({ kind: 'refund', amount: part, currency })
    await expect(payments.readCharge(ref)).resolves.toMatchObject({ kind: 'settled', refundedAmount: part, refunds: [{ amount: part, currency }] })
    await expect(payments.reconcileRefund({ providerChargeId: 'pi_1', refundKey: 'refund-1', amountMinor: part, currency }))
      .resolves.toMatchObject({ kind: 'confirmed', amountMinor: part, currency })
  })

  it('is held, and a part of it is captured', async () => {
    const { client, sent } = shop()
    const holds = stripeHolds('sk_test_1', { stripe: client })
    await holds.startHold(request)
    const intent = await client.paymentIntents.retrieve('pi_1')
    vi.spyOn(client.paymentIntents, 'retrieve').mockResolvedValueOnce({ ...intent, status: 'requires_capture' } as never)
    await expect(holds.captureHold(ref, part)).resolves.toMatchObject({ kind: 'captured', amount: part, currency })
    expect(sent).toEqual([atStripe, partAtStripe])
  })

  it('is taken from a saved method', async () => {
    const { client, sent } = shop()
    const saved = stripeSaved('sk_test_1', { stripe: client })
    const started = await saved.startCharge({ ...request, customerRef: 'cus_1', methodRef: 'pm_1' })
    await expect(saved.charge({ ...ref, ...started })).resolves.toMatchObject({ kind: 'captured', amount, currency })
    expect(sent).toEqual([atStripe])
  })
})

describe('an amount that Stripe has no way to say', () => {
  it('is refused before anything is sent', async () => {
    const { payments, client, sent } = shop()
    const odd = { chargeKey: 'order-1', amount: 5001n, currency: 'KWD' }
    await expect(payments.charge(odd)).rejects.toMatchObject({ code: 'INVALID_AMOUNT', context: { value: '5001' } })
    await expect(stripeHolds('sk_test_1', { stripe: client }).startHold(odd)).rejects.toMatchObject({ code: 'INVALID_AMOUNT' })
    await expect(payments.charge({ ...odd, amount: 2n ** 60n, currency: 'EUR' })).rejects.toMatchObject({ code: 'INVALID_AMOUNT' })
    await expect(payments.charge({ ...odd, amount: 50 as unknown as bigint, currency: 'EUR' })).rejects.toMatchObject({ code: 'INVALID_AMOUNT' })
    for (const wrong of [5001n, 0n]) expect(() => payments.checkAmount!(wrong, 'KWD')).toThrow(expect.objectContaining({ code: 'INVALID_AMOUNT' }))
    expect(() => payments.checkAmount!(5000n, 'KWD')).not.toThrow()
    expect(sent).toEqual([])
  })

  it('has no number that Stripe could mean with it', () => {
    expect(() => fromStripeAmount(1250, 'isk')).toThrow('ISK')
    expect(() => fromStripeAmount(12.5, 'eur')).toThrow('Stripe amount')
    expect([fromStripeAmount(500, 'isk'), toStripeAmount(5n, 'isk'), fromStripeAmount(0, 'ugx')]).toEqual([5n, 500, 0n])
  })
})

it('refunds only in the currency of the payment', async () => {
  const { payments, client, pay, sent } = shop()
  await payments.charge({ chargeKey: 'order-1', amount: 5000n, currency: 'ISK' })
  pay()
  sent.length = 0
  const refund = { refundKey: 'refund-1', chargeKey: 'order-1', refundId: '1', providerChargeId: 'pi_1', amount: 5000n, currency: 'USD' }
  const resolving = stripe({ secretKey: 'sk_test_1', webhookSecret: 'whsec_1', stripe: client, resolvePaymentIntentId: async () => 'pi_1' })
  for (const provider of [payments, resolving]) {
    await expect(provider.refund(refund)).rejects.toMatchObject({ code: 'INVALID_REQUEST', context: { field: 'currency' } })
  }
  expect(sent).toEqual([])
})
