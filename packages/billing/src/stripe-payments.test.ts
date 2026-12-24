// Reads, cancels and refunds payments at a Stripe that keeps them.
import type Stripe from 'stripe'
import { describe, expect, it, vi } from 'vitest'
import { stripe, type StripeCreds } from './stripe.js'

type Refund = { id: string; status: string; amount: number; currency: string; payment_intent: string; metadata: Record<string, string> }
type Intent = { id: string; status: string; amount: number; amount_received: number; currency: string; client_secret: string; metadata: Record<string, string> } & Record<string, unknown>

function fakeStripe(over: Partial<Intent> = {}, options: Partial<StripeCreds> = {}) {
  const intent: Intent = {
    id: 'pi_1', status: 'requires_payment_method', amount: 1250, amount_received: 0, currency: 'usd', client_secret: 'pi_1_secret_1',
    metadata: { chargeKey: 'order-1' }, transfer_data: null, application_fee_amount: null, ...over,
  }
  const refunds: Refund[] = []
  const create = vi.fn(async (body: { amount: number; metadata: Record<string, string> }) => {
    const refund = { id: `re_${refunds.length + 1}`, status: 'succeeded', currency: intent.currency, payment_intent: intent.id, ...body }
    refunds.unshift(refund)
    return refund
  })
  const cancel = vi.fn(async () => {
    if (!intent.status.startsWith('requires_')) throw new Error('You cannot cancel this PaymentIntent')
    return Object.assign(intent, { status: 'canceled' })
  })
  /** Two refunds per page, so that a third one needs the next page. */
  const list = vi.fn(async ({ starting_after: after }: { starting_after?: string }) => {
    const start = after === undefined ? 0 : refunds.findIndex(({ id }) => id === after) + 1
    return { data: refunds.slice(start, start + 2), has_more: refunds.length > start + 2 }
  })
  const client = { paymentIntents: { retrieve: vi.fn(async () => ({ ...intent })), cancel }, refunds: { create, list } } as unknown as Stripe
  return { intent, refunds, create, cancel, payments: stripe({ secretKey: 'sk_test_1', webhookSecret: 'whsec_1', stripe: client, ...options }) }
}
const ref = { chargeKey: 'order-1', providerRef: 'pi_1' }
const paid = { status: 'succeeded', amount_received: 1250 }

describe('readCharge', () => {
  it.each([
    ['requires_payment_method', {}, { kind: 'requires_client_action', clientSecret: 'pi_1_secret_1' }],
    ['requires_action', { next_action: { type: 'redirect_to_url' } }, { kind: 'requires_client_action', clientSecret: 'pi_1_secret_1' }],
    ['requires_action', { next_action: { type: 'oxxo_display_details' } }, { kind: 'pending' }],
    ['processing', {}, { kind: 'pending' }],
    ['canceled', {}, { kind: 'cancelled' }],
    ['succeeded', { amount_received: 1250 }, { kind: 'settled', amount: 1250n, currency: 'USD' }],
  ])('says what %s with %o means', async (status, over, expected) => {
    await expect(fakeStripe({ status, ...over }).payments.readCharge(ref)).resolves.toEqual({ ...ref, ...expected })
  })

  it('counts what went back, over all pages', async () => {
    const { payments, refunds } = fakeStripe(paid)
    for (const [index, amount] of [100n, 200n, 300n].entries()) await payments.refund({ refundKey: `r-${index}`, providerChargeId: 'pi_1', amount, currency: 'USD' })
    refunds.push({ id: 're_by_hand', status: 'failed', amount: 500, currency: 'usd', payment_intent: 'pi_1', metadata: {} })
    const reading = await payments.readCharge(ref)
    expect(reading).toMatchObject({ kind: 'settled', amount: 1250n, refundedAmount: 600n })
    expect(reading).toHaveProperty('refunds', expect.arrayContaining([
      { id: 're_1', status: 'succeeded', amount: 100n, currency: 'USD', refundKey: 'r-0' }, { id: 're_by_hand', status: 'failed', amount: 500n, currency: 'USD' },
    ]))
    await payments.refund({ refundKey: 'rest', providerChargeId: 'pi_1', amount: 650n, currency: 'USD' })
    await expect(payments.readCharge(ref)).resolves.toMatchObject({ kind: 'refunded', amount: 1250n })
  })

  it.each([
    ['another charge', { chargeKey: 'order-2' }, 'INVALID_REQUEST'],
    ['another amount', { amount: 1000n }, 'CHARGE_CONFLICT'],
    ['another currency', { currency: 'EUR' }, 'CHARGE_CONFLICT'],
    ['an ID that is no payment', { providerRef: 'ch_1' }, 'INVALID_REQUEST'],
  ])('refuses %s', async (_name, over, code) => {
    const { payments } = fakeStripe(paid)
    await expect(payments.readCharge({ ...ref, amount: 1250n, currency: 'usd', ...over })).rejects.toMatchObject({ code })
  })

  it('leaves a hold to checkHold', async () => {
    const { payments } = fakeStripe({ capture_method: 'manual', metadata: { chargeKey: 'order-1', openprim: 'hold' } })
    await expect(payments.readCharge(ref)).rejects.toThrow('checkHold')
  })
})

describe('cancelCharge', () => {
  it('ends a payment that nobody has paid, and may be repeated', async () => {
    const { payments, cancel } = fakeStripe()
    await expect(payments.cancelCharge(ref)).resolves.toEqual({ kind: 'cancelled', ...ref })
    await expect(payments.cancelCharge(ref)).resolves.toEqual({ kind: 'cancelled', ...ref })
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it.each([['succeeded', 'settled'], ['processing', 'pending']])('leaves one that is %s alone', async (status, kind) => {
    const { payments, cancel } = fakeStripe({ status, amount_received: 1250 })
    await expect(payments.cancelCharge(ref)).resolves.toMatchObject({ kind })
    expect(cancel).not.toHaveBeenCalled()
  })

  it('says that it is paid when the buyer was faster', async () => {
    const { payments, cancel, intent } = fakeStripe()
    cancel.mockImplementationOnce(async () => { Object.assign(intent, paid); throw new Error('You cannot cancel this PaymentIntent') })
    await expect(payments.cancelCharge(ref)).resolves.toMatchObject({ kind: 'settled', amount: 1250n })
  })

  it('throws when Stripe did not cancel it, so nobody takes it for ended', async () => {
    const { payments, cancel } = fakeStripe()
    cancel.mockRejectedValueOnce(new Error('no answer'))
    await expect(payments.cancelCharge(ref)).rejects.toThrow('no answer')
  })
})

describe('refund of a payment from your own order', () => {
  const request = { refundKey: 'late-1', providerChargeId: 'pi_1', amount: 500n, currency: 'USD' }

  it('sends the money once, also when Stripe has forgotten the key', async () => {
    const { payments, create } = fakeStripe(paid)
    const first = await payments.refund(request)
    expect(first).toEqual({ kind: 'refunded', refundKey: 'refund:order-1:re_1', chargeKey: 'pi_1', providerRef: 're_1', amount: 500n, currency: 'USD', providerChargeId: 'pi_1' })
    await expect(payments.refund(request)).resolves.toEqual(first)
    expect(create).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledWith({ payment_intent: 'pi_1', amount: 500, metadata: { platformRefundKey: 'late-1' } }, { idempotencyKey: 'late-1' })
    await expect(payments.refund({ ...request, amount: 700n })).rejects.toMatchObject({ code: 'INVALID_REQUEST', context: { field: 'refundKey' } })
  })

  it('takes the share of a seller back when the payment gave them one', async () => {
    const { payments, create } = fakeStripe({ ...paid, transfer_data: { destination: 'acct_1' }, application_fee_amount: 100 })
    await payments.refund(request)
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ reverse_transfer: true, refund_application_fee: true }), expect.anything())
  })

  it('refuses a payment of another charge', async () => {
    const { payments, create } = fakeStripe(paid)
    await expect(payments.refund({ ...request, chargeKey: 'order-2' })).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    await expect(payments.refund({ ...request, chargeKey: 'order-1' })).resolves.toMatchObject({ kind: 'refunded' })
    expect(create).toHaveBeenCalledTimes(1)
  })

  it.each([['pending', 'pending'], ['requires_action', 'pending']])('is %s until Stripe is done', async (status, kind) => {
    const { payments, refunds, create } = fakeStripe(paid)
    refunds.push({ id: 're_1', status, amount: 500, currency: 'usd', payment_intent: 'pi_1', metadata: { platformRefundKey: 'late-1' } })
    await expect(payments.refund(request)).resolves.toEqual({ kind })
    expect(create).not.toHaveBeenCalled()
  })

  it('still asks resolvePaymentIntentId when you have it', async () => {
    const resolvePaymentIntentId = vi.fn(async () => 'pi_1')
    const { payments, create } = fakeStripe(paid, { resolvePaymentIntentId, refundRouting: 'platform' })
    await payments.refund({ chargeKey: 'order-1', refundKey: 'late-1', refundId: '1', amount: 500n, currency: 'USD' })
    expect(resolvePaymentIntentId).toHaveBeenCalledWith('order-1')
    expect(create).toHaveBeenCalledTimes(1)
  })
})
