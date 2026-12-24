import { describe, expect, it, vi } from 'vitest'
import Stripe from 'stripe'
import { stripe, type StripeCreds, type StripeChargeRequest } from './stripe.js'

const key = 'original-charge', pi = 'pi_original_platform', refundKey = 'original-refund'
const source = { refundId: '11111111-1111-4111-8111-111111111111', refundKey, chargeKey: key, providerChargeId: pi, amount: 1000n, currency: 'USD' }
function fixture(refundRouting?: 'platform' | 'legacy-connect') {
  const create = vi.fn().mockResolvedValue({ id: 're_original', status: 'succeeded', amount: 1000, currency: 'usd' })
  const client = { refunds: { create }, paymentIntents: { create: vi.fn(), retrieve: vi.fn().mockResolvedValue({ metadata: { chargeKey: key } }) } } as unknown as Stripe
  const creds: StripeCreds = { secretKey: 'sk_test_offline', webhookSecret: 'whsec_offline', stripe: client,
    resolvePaymentIntentId: vi.fn().mockResolvedValue(pi), ...(refundRouting ? { refundRouting } : {}) }
  return { create, client, creds }
}
describe('explicit server-owned Stripe refund routing', () => {
  it('preserves legacy default flags, original idempotency and result identity', async () => {
    for (const mode of [undefined, 'legacy-connect'] as const) {
      const f = fixture(mode), provider = stripe(f.creds)
      const result = await provider.refund(source)
      expect(f.create).toHaveBeenCalledWith({ payment_intent: pi, amount: 1000, reverse_transfer: true, refund_application_fee: true,
        metadata: { platformRefundKey: refundKey } }, { idempotencyKey: refundKey })
      expect(result).toMatchObject({ kind: 'refunded', chargeKey: key, providerRef: 're_original', refundKey: 'refund:original-charge:re_original' })
    }
  })
  it('omits only destination reversal flags for a captured explicit platform factory', async () => {
    const f = fixture('platform'), provider = stripe(f.creds)
    f.creds.refundRouting = 'legacy-connect'
    const untrusted = { ...source, reverse_transfer: true, refund_application_fee: true, refundRouting: 'legacy-connect' }
    const result = await provider.refund(untrusted)
    expect(f.create).toHaveBeenCalledWith({ payment_intent: pi, amount: 1000, metadata: { platformRefundKey: refundKey } }, { idempotencyKey: refundKey })
    expect(result).toMatchObject({ kind: 'refunded', chargeKey: key, providerRef: 're_original' })
    expect(f.creds.resolvePaymentIntentId).toHaveBeenCalledWith(key)
  })
  it('rejects malformed or contradictory factory routing without invoking a provider or authorizer', () => {
    for (const value of ['', 'automatic', null, true, {}]) {
      const f = fixture()
      expect(() => stripe({ ...f.creds, refundRouting: value as never })).toThrow(expect.objectContaining({ name: 'InvalidRequestError', context: { field: 'refundRouting' } }))
      expect(f.create).not.toHaveBeenCalled()
    }
    const f = fixture('platform'), authorizeConnectSplit = vi.fn().mockResolvedValue(true)
    expect(() => stripe({ ...f.creds, authorizeConnectSplit })).toThrow(expect.objectContaining({ name: 'InvalidRequestError', context: { field: 'refundRouting' } }))
    expect(authorizeConnectSplit).not.toHaveBeenCalled()
  })
  it('does not allow a typed charge extension to create a Connect transfer in platform mode', async () => {
    const f = fixture('platform'), provider = stripe(f.creds)
    const request: StripeChargeRequest = { chargeKey: key, amount: 1000n, currency: 'USD', stripe: { connectDestination: 'acct_other' } }
    await expect(provider.charge(request)).rejects.toThrow(expect.objectContaining({ name: 'InvalidRequestError', context: { field: 'stripe' } }))
    expect(f.client.paymentIntents.create).not.toHaveBeenCalled()
    await expect(provider.charge({ chargeKey: key, amount: 1000n, currency: 'USD', stripe: {} } as StripeChargeRequest)).rejects.toThrow(expect.objectContaining({ name: 'InvalidRequestError', context: { field: 'stripe' } }))
    expect(f.create).not.toHaveBeenCalled()
  })
  it('serializes the platform policy through the installed SDK without a real provider endpoint', async () => {
    const methods: string[] = []
    const refund = { object: 'refund', id: 're_original', payment_intent: pi, status: 'succeeded', amount: 1000, currency: 'usd', metadata: { platformRefundKey: refundKey } }
    const fetcher: typeof fetch = async (input, init) => {
      methods.push(init?.method ?? '')
      const url = new URL(String(input))
      expect(url.origin).toBe('https://api.stripe.com')
      if (url.pathname === '/v1/payment_intents/' + pi) {
        expect(init?.method).toBe('GET')
        return new Response(JSON.stringify({ object: 'payment_intent', id: pi, metadata: { chargeKey: key } }), { headers: { 'content-type': 'application/json' } })
      }
      expect(url.pathname).toBe('/v1/refunds')
      if (init?.method === 'GET') {
        expect(url.searchParams.get('payment_intent')).toBe(pi); expect(url.searchParams.get('limit')).toBe('100')
        expect(init.body).toBeUndefined()
        return new Response(JSON.stringify({ object: 'list', data: [refund], has_more: false }), { headers: { 'content-type': 'application/json' } })
      }
      expect(init?.method).toBe('POST')
      const fields = new URLSearchParams(String(init?.body)), headers = new Headers(init?.headers)
      expect(fields.get('payment_intent')).toBe(pi); expect(fields.get('amount')).toBe('1000')
      expect(fields.get('metadata[platformRefundKey]')).toBe(refundKey)
      expect(fields.has('reverse_transfer')).toBe(false); expect(fields.has('refund_application_fee')).toBe(false)
      expect(headers.get('idempotency-key')).toBe(refundKey)
      return new Response(JSON.stringify(refund),
        { headers: { 'content-type': 'application/json' } })
    }
    const client = new Stripe('sk_test_offline', { httpClient: Stripe.createFetchHttpClient(fetcher), maxNetworkRetries: 0 })
    const provider = stripe({ secretKey: 'sk_test_offline', webhookSecret: 'whsec_offline', stripe: client,
      refundRouting: 'platform', resolvePaymentIntentId: async () => pi } satisfies StripeCreds)
    const submitted = await provider.refund(source)
    expect(submitted).toMatchObject({ refundKey: 'refund:original-charge:re_original' })
    expect(await provider.reconcileRefund({ providerChargeId: pi, amountMinor: 1000n, currency: 'USD', refundKey }))
      .toEqual({ kind: 'confirmed', providerRefundId: refund.id, amountMinor: 1000n, currency: 'USD' })
    // With the charge key, the lookup names the refund as the submission did.
    expect(await provider.reconcileRefund({ providerChargeId: pi, amountMinor: 1000n, currency: 'USD', refundKey, chargeKey: source.chargeKey }))
      .toMatchObject({ refundKey: 'refund:original-charge:re_original' })
    expect(methods).toEqual(['GET', 'POST', 'GET', 'GET', 'GET'])
  })
})
