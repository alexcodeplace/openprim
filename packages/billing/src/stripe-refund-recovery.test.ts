import Stripe from 'stripe'
import { describe, expect, it, vi } from 'vitest'
import { stripe } from './stripe.js'
import { idempotencyKey, type RefundReconciliationRequest } from './index.js'

const request = (): RefundReconciliationRequest => ({ providerChargeId: 'pi_original', refundKey: 'refund-original', amountMinor: 700n, currency: 'USD' })
function refund(id = 're_original', overrides: Record<string, unknown> = {}) {
  return { id, object: 'refund', amount: 700, currency: 'usd', payment_intent: 'pi_original', status: 'succeeded',
    metadata: { platformRefundKey: 'refund-original' }, ...overrides }
}
function fixture(pages: unknown[] = [{ data: [refund()], has_more: false }]) {
  const create = vi.fn().mockResolvedValue(refund()), list = vi.fn()
  for (const page of pages) list.mockResolvedValueOnce(page)
  const sdk = { refunds: { create, list } } as unknown as Stripe
  return { create, list, provider: stripe({ stripe: sdk, secretKey: 'sk_test_fixture', webhookSecret: 'whsec_fixture' }) }
}

describe('original Stripe refund recovery', () => {
  it('only reads the original source and never creates another refund, including repeated recovery', async () => {
    const { provider, create, list } = fixture([{ data: [refund()], has_more: false }, { data: [refund()], has_more: false }])
    const expected = { kind: 'confirmed', providerRefundId: 're_original', amountMinor: 700n, currency: 'USD' }
    expect(await provider.reconcileRefund(request())).toEqual(expected)
    expect(await provider.reconcileRefund(request())).toEqual(expected)
    expect(create).not.toHaveBeenCalled()
    expect(list).toHaveBeenCalledTimes(2)
    expect(list).toHaveBeenNthCalledWith(1, { payment_intent: 'pi_original', limit: 100 })
  })
  it('finds a refund whose id starts with pyr_', async () => {
    const { provider } = fixture([{ data: [refund('pyr_original')], has_more: false }])
    await expect(provider.reconcileRefund(request())).resolves.toMatchObject({ kind: 'confirmed', providerRefundId: 'pyr_original' })
  })

  it.each(['pending', 'requires_action', null, 'future_status'])('retains uncertain original status %s without mutation', async status => {
    const { provider, create, list } = fixture([{ data: [refund('re_original', { status })], has_more: false }])
    expect(await provider.reconcileRefund(request())).toEqual({ kind: 'pending_or_unknown' })
    expect(list).toHaveBeenCalledOnce(); expect(create).not.toHaveBeenCalled()
  })
  it.each(['failed', 'canceled'])('uses only a complete exact %s original as definite failure', async status => {
    const { provider, create } = fixture([{ data: [refund('re_original', { status })], has_more: false }])
    expect(await provider.reconcileRefund(request())).toEqual({ kind: 'definite_failure', code: status.toUpperCase() })
    expect(create).not.toHaveBeenCalled()
  })
  it.each([
    [], [refund('re_untracked', { metadata: {} })], [refund('re_other', { metadata: { platformRefundKey: 'another-operation' } })],
    [refund('re_original', { payment_intent: 'pi_other' })], [refund('re_original', { amount: 701 })],
    [refund('re_original', { amount: Number.MAX_SAFE_INTEGER + 1 })], [refund('re_original', { currency: 'eur' })],
    [refund(), refund('re_second')], new Array(1),
  ].map(data => ({ data })))('does not infer a refund from absent, foreign, ambiguous or malformed evidence %j', async ({ data }) => {
    const { provider, create } = fixture([{ data, has_more: false }])
    expect(await provider.reconcileRefund(request())).toEqual({ kind: 'pending_or_unknown' })
    expect(create).not.toHaveBeenCalled()
  })
  it('reads through native cursor pages and does not confuse an unrelated refund with its original', async () => {
    const { provider, create, list } = fixture([
      { data: [refund('re_newer', { metadata: {} })], has_more: true },
      { data: [refund('re_original', { payment_intent: { id: 'pi_original' } })], has_more: false },
    ])
    expect(await provider.reconcileRefund(request())).toMatchObject({ kind: 'confirmed', providerRefundId: 're_original' })
    expect(list).toHaveBeenNthCalledWith(2, { payment_intent: 'pi_original', limit: 100, starting_after: 're_newer' })
    expect(create).not.toHaveBeenCalled()
  })
  it('does not return early before a later duplicate original is excluded', async () => {
    const { provider, create, list } = fixture([
      { data: [refund()], has_more: true }, { data: [refund('re_duplicate')], has_more: false },
    ])
    expect(await provider.reconcileRefund(request())).toEqual({ kind: 'pending_or_unknown' })
    expect(list).toHaveBeenCalledTimes(2); expect(create).not.toHaveBeenCalled()
  })
  it('bounds incomplete, nonadvancing and malformed pagination without new effects', async () => {
    const cases = [
      [{ data: [], has_more: true }], [{ data: [refund()], has_more: 'yes' }],
      [{ data: [refund('re_loop', { metadata: {} })], has_more: true }, { data: [refund('re_loop', { metadata: {} })], has_more: true }],
      Array.from({ length: 10 }, (_, page) => ({ data: Array.from({ length: 100 }, (_, index) => refund('re_' + page + '_' + index, { metadata: {} })), has_more: true })),
    ]
    for (const pages of cases) {
      const { provider, create, list } = fixture(pages)
      expect(await provider.reconcileRefund(request())).toEqual({ kind: 'pending_or_unknown' })
      expect(list.mock.calls.length).toBeGreaterThan(0); expect(list.mock.calls.length).toBeLessThanOrEqual(10)
      expect(create).not.toHaveBeenCalled()
    }
  })
  it('keeps list failures uncertain and copies the input before a provider await', async () => {
    const { provider, create, list } = fixture([])
    list.mockRejectedValueOnce(new Error('private provider diagnostic'))
    expect(await provider.reconcileRefund(request())).toEqual({ kind: 'pending_or_unknown' })
    let finish!: (value: unknown) => void
    const reply = new Promise(resolve => { finish = resolve })
    list.mockReturnValueOnce(reply); create.mockReturnValueOnce(reply)
    const input = request(), pending = provider.reconcileRefund(input)
    input.providerChargeId = 'pi_other'; input.refundKey = 'other'; input.amountMinor = 1n; input.currency = 'EUR'
    finish({ data: [refund()], has_more: false })
    expect(await pending).toEqual({ kind: 'confirmed', providerRefundId: 're_original', amountMinor: 700n, currency: 'USD' })
    expect(create).not.toHaveBeenCalled()
  })
  it('rejects invalid scalar identity and unsafe amount before any provider call', async () => {
    const { provider, create, list } = fixture()
    for (const value of [0n, -1n, BigInt(Number.MAX_SAFE_INTEGER) + 1n]) {
      expect(await provider.reconcileRefund({ ...request(), amountMinor: value })).toEqual({ kind: 'definite_failure', code: 'INVALID_AMOUNT' })
    }
    for (const value of [{ providerChargeId: '' }, { providerChargeId: 'ch_not_a_pi' }, { refundKey: '' }, { currency: 'not-currency' }]) {
      await expect(provider.reconcileRefund({ ...request(), ...value })).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    }
    expect(list).not.toHaveBeenCalled(); expect(create).not.toHaveBeenCalled()
  })
})

describe('original refund submission correlation', () => {
  it('snapshots the approved original request and stores its provider key without changing ledger-key convergence', async () => {
    const create = vi.fn().mockResolvedValue(refund())
    let finish!: (value: string) => void
    const resolvePaymentIntentId = vi.fn().mockImplementation(() => new Promise<string>(resolve => { finish = resolve }))
    const provider = stripe({ secretKey: 'sk_test_fixture', webhookSecret: 'whsec_fixture',
      stripe: { refunds: { create }, paymentIntents: { retrieve: async () => ({ metadata: { chargeKey: 'charge-original' } }) } } as unknown as Stripe, resolvePaymentIntentId })
    const input = { chargeKey: 'charge-original', refundKey: 'refund-original', refundId: 'original', amount: 700n, currency: 'USD', providerChargeId: 'pi_original' }
    const result = provider.refund(input)
    input.chargeKey = 'charge-changed'; input.refundKey = 'changed-key'; input.amount = 1n
    finish('pi_original')
    expect(await result).toEqual({ kind: 'refunded', refundKey: idempotencyKey(['refund', 'charge-original', 're_original']),
      chargeKey: 'charge-original', providerRef: 're_original', amount: 700n, currency: 'USD', providerChargeId: 'pi_original' })
    expect(create).toHaveBeenCalledWith({ payment_intent: 'pi_original', amount: 700, reverse_transfer: true,
      refund_application_fee: true, metadata: { platformRefundKey: 'refund-original' } }, { idempotencyKey: 'refund-original' })
  })
  it('does not allow the generic provider reference to bypass original authority', async () => {
    const create = vi.fn(), provider = stripe({ secretKey: 'sk_test_fixture', webhookSecret: 'whsec_fixture',
      stripe: { refunds: { create } } as unknown as Stripe, resolvePaymentIntentId: async () => 'pi_original' })
    await expect(provider.refund({ chargeKey: 'charge-original', refundKey: 'refund-original', refundId: 'original', amount: 700n, currency: 'USD',
      providerChargeId: 'pi_other' })).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    expect(create).not.toHaveBeenCalled()
  })
  it('uses real installed SDK GET query serialization with an offline, fixed-host transport', async () => {
    const observed: { url: string; method: string }[] = []
    const fetcher: typeof fetch = async (input, init) => {
      const url = new URL(String(input)); observed.push({ url: url.href, method: init?.method ?? 'GET' })
      expect(url.origin).toBe('https://api.stripe.com'); expect(url.pathname).toBe('/v1/refunds')
      expect(init?.method).toBe('GET'); expect(url.searchParams.get('payment_intent')).toBe('pi_original')
      expect(url.searchParams.get('limit')).toBe('100')
      return new Response(JSON.stringify({ object: 'list', url: '/v1/refunds', data: [refund()], has_more: false }),
        { status: 200, headers: { 'content-type': 'application/json', 'request-id': 'req_offline' } })
    }
    const sdk = new Stripe('sk_test_offline_fixture', { httpClient: Stripe.createFetchHttpClient(fetcher), maxNetworkRetries: 0 })
    const provider = stripe({ stripe: sdk, secretKey: 'sk_test_offline_fixture', webhookSecret: 'whsec_offline_fixture' })
    expect(await provider.reconcileRefund(request())).toMatchObject({ kind: 'confirmed', providerRefundId: 're_original' })
    expect(observed).toHaveLength(1); expect(observed[0]!.method).toBe('GET')
  })
})
