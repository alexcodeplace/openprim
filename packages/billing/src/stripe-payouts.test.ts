import type Stripe from 'stripe'
import { describe, expect, it, vi } from 'vitest'
import type { PayoutRequest } from './payouts.js'
import { stripe } from './stripe.js'

const request: PayoutRequest = { payoutId: '6a293db4-c26e-444a-a421-c77817b1a2dd', amountMinor: 5031n, currency: 'EUR', recipient: { kind: 'account', id: 'acct_partner1' } }
const key = 'payout:6a293db4-c26e-444a-a421-c77817b1a2dd'
const transfer = { id: 'tr_1', amount: 5031, currency: 'eur', destination: 'acct_partner1', reversed: false, metadata: { payoutId: request.payoutId } }

function open() {
  const transfers = { create: vi.fn(async () => transfer as unknown), retrieve: vi.fn(async () => transfer as unknown), list: vi.fn(async () => ({ data: [transfer] as unknown[] })) }
  return { transfers, payments: stripe({ secretKey: 'sk_test', webhookSecret: 'whsec_test', stripe: { transfers } as unknown as Stripe }) }
}

describe('paying a partner through Stripe', () => {
  it('moves the money once, under the ID of the payout', async () => {
    const { transfers, payments } = open()
    expect(await payments.submitPayout(request)).toEqual({ status: 'paid', providerRef: 'tr_1' })
    expect(transfers.create).toHaveBeenCalledExactlyOnceWith(
      { amount: 5031, currency: 'eur', destination: 'acct_partner1', transfer_group: key, metadata: { payoutId: request.payoutId } }, { idempotencyKey: key })
  })

  it.each([['ISK', 500n, 50_000], ['JPY', 500n, 500], ['KWD', 5000n, 5000]])('sends an amount in %s as Stripe counts it', async (currency, amountMinor, amount) => {
    const { transfers, payments } = open()
    transfers.create.mockResolvedValue({ ...transfer, currency: currency.toLowerCase(), amount })
    expect(await payments.submitPayout({ ...request, currency, amountMinor })).toMatchObject({ status: 'paid' })
    expect(transfers.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ amount }), { idempotencyKey: key })
  })

  it.each([
    [{ type: 'StripeInvalidRequestError', code: 'balance_insufficient' }, { status: 'failed', code: 'STRIPE_BALANCE_INSUFFICIENT' }],
    [{ type: 'StripePermissionError' }, { status: 'failed', code: 'STRIPE_REFUSED' }],
    [{ type: 'StripeConnectionError' }, { status: 'unknown', code: 'STRIPE_TRANSFER_UNCERTAIN' }],
    [{ type: 'StripeIdempotencyError', code: 'idempotency_key_in_use' }, { status: 'unknown', code: 'STRIPE_TRANSFER_UNCERTAIN' }],
    [{ type: 'StripeInvalidRequestError', code: 'idempotency_key_in_use' }, { status: 'unknown', code: 'STRIPE_TRANSFER_UNCERTAIN' }],
    [new Error('socket hang up'), { status: 'unknown', code: 'STRIPE_TRANSFER_UNCERTAIN' }],
  ])('says it failed only when Stripe certainly moved nothing: %o', async (error, outcome) => {
    const { transfers, payments } = open()
    transfers.create.mockRejectedValue(error)
    expect(await payments.submitPayout(request)).toEqual(outcome)
  })

  it('finds a transfer whose answer was lost', async () => {
    const { transfers, payments } = open()
    expect(await payments.findPayout!(request)).toEqual({ status: 'paid', providerRef: 'tr_1' })
    expect(transfers.list).toHaveBeenCalledWith({ transfer_group: key, limit: 2 })
    transfers.list.mockResolvedValue({ data: [] })
    expect(await payments.findPayout!(request)).toBeNull()
    expect(transfers.create).not.toHaveBeenCalled()
  })

  it('reads a transfer, also one that was made without an ID of ours, but none that is for something else', async () => {
    const { transfers, payments } = open()
    transfers.retrieve.mockResolvedValue({ ...transfer, metadata: {} })
    expect(await payments.readPayout(request, 'tr_1')).toEqual({ status: 'paid', providerRef: 'tr_1' })
    transfers.retrieve.mockResolvedValue({ ...transfer, reversed: true })
    expect(await payments.readPayout(request, 'tr_1')).toMatchObject({ status: 'failed', code: 'STRIPE_TRANSFER_REVERSED' })
    for (const other of [{ amount: 1 }, { currency: 'usd' }, { destination: 'acct_other' }, { metadata: { payoutId: 'other' } }]) {
      transfers.retrieve.mockResolvedValue({ ...transfer, ...other })
      await expect(payments.readPayout(request, 'tr_1')).rejects.toMatchObject({ code: 'PAYOUT_INVALID_RESPONSE' })
    }
  })

  it('refuses what Stripe can never pay, before anything is sent', async () => {
    const { transfers, payments } = open()
    for (const [wrong, code] of [
      [{ recipient: { kind: 'email', id: 'ada@example.com' } }, 'PAYOUT_UNSUPPORTED_RECIPIENT'],
      [{ recipient: { kind: 'account', id: 'ABCDEFGHIJKLM' } }, 'PAYOUT_UNSUPPORTED_RECIPIENT'],
      [{ currency: 'KWD', amountMinor: 5031n }, 'PAYOUT_INVALID_INPUT'],
    ] as const) {
      expect(() => payments.checkPayout!({ ...request, ...wrong })).toThrow(expect.objectContaining({ code }))
      await expect(payments.submitPayout({ ...request, ...wrong })).rejects.toMatchObject({ code })
    }
    expect(transfers.create).not.toHaveBeenCalled()
  })
})
