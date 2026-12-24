// PayPal requests go out through @openprim/util/outbound-fetch with redirect 'manual' (Workers refuse 'error'): a redirect
// answer is refused and its Location is never requested with the bearer token.
import { describe, expect, it, vi } from 'vitest'
import { PaypalProvider } from './index.js'
import type { PayoutRequest } from '../payouts.js'

const TARGET = 'https://redirect-target.invalid/landing'
const moved = (status: number) => new Response(null, { status, headers: { location: TARGET } })

const token = () => Response.json({ access_token: 'fixture-token', expires_in: 3600 })
function provider(answer: (url: string, init?: RequestInit) => Response, signIn = token) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, ...(init ? { init } : {}) })
    if (url.endsWith('/v1/oauth2/token')) return signIn()
    return answer(url, init)
  }) as unknown as typeof fetch
  return { client: new PaypalProvider({ clientId: 'fixture', clientSecret: 'fixture', webhookId: 'fixture', apiBaseUrl: 'https://api-m.sandbox.paypal.com', fetch: fetcher }), calls }
}

const settle = (promise: Promise<unknown>) => promise.then(value => ({ value }), (error: unknown) => ({ error }))

describe('PayPal redirect answers', () => {
  it.each([301, 302, 303, 307, 308])('a sign-in answered %s fails, and the client secret goes nowhere else', async status => {
    const { client, calls } = provider(() => Response.json({}), () => moved(status))
    expect(await settle(client.charge({ chargeKey: 'order-1', amount: 1000n, currency: 'USD' }))).toMatchObject({ error: { name: 'PaypalApiError', status } })
    expect(calls.map(call => [call.url, call.init?.redirect])).toEqual([['https://api-m.sandbox.paypal.com/v1/oauth2/token', 'manual']])
  })

  it.each([301, 302, 307, 308])('a payout answered %s is not submitted and the Location is never requested', async status => {
    const request: PayoutRequest = { payoutId: '6a293db4-c26e-444a-a421-c77817b1a2dd', amountMinor: 5031n, currency: 'USD', recipient: { kind: 'email', id: 'member@example.test' } }
    const { client, calls } = provider(() => moved(status))
    const outcome = await settle(client.submitPayout(request))
    expect(outcome).not.toMatchObject({ value: { status: 'submitted' } })
    const payout = calls.filter(call => call.url.endsWith('/v1/payments/payouts'))
    expect(payout).toHaveLength(1)
    expect(payout[0]!.init?.redirect).toBe('manual')
    expect(calls.some(call => call.url.startsWith(TARGET))).toBe(false)
  })

  it.each([301, 302, 307, 308])('a subscription read answered %s rejects and the Location is never requested', async status => {
    const { client, calls } = provider(() => moved(status))
    expect(await settle(client.getSubscription('I-ABCDEF123456'))).toHaveProperty('error')
    expect(calls.filter(call => !call.url.endsWith('/v1/oauth2/token')).every(call => call.init?.redirect === 'manual')).toBe(true)
    expect(calls.some(call => call.url.startsWith(TARGET))).toBe(false)
  })

  it.each([301, 302, 307, 308])('a sale refund answered %s is never confirmed and the Location is never requested', async status => {
    const { client, calls } = provider(() => moved(status))
    const outcome = await settle(client.refundSale({ providerChargeId: 'SALE-1', amountMinor: 325n, currency: 'USD', refundKey: 'staff-refund-1' }))
    expect(outcome).not.toMatchObject({ value: { kind: 'confirmed' } })
    const refund = calls.filter(call => call.url.endsWith('/v1/payments/sale/SALE-1/refund'))
    expect(refund).toHaveLength(1)
    expect(refund[0]!.init?.redirect).toBe('manual')
    expect(calls.some(call => call.url.startsWith(TARGET))).toBe(false)
  })
})

describe('PayPal that does not answer', () => {
  it('has 15 seconds for a request', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const { client, calls } = provider(() => new Promise<Response>(() => {}) as unknown as Response)
      const outcome = settle(client.charge({ chargeKey: 'order-1', amount: 1000n, currency: 'USD' }))
      while (calls.length < 2) await new Promise((resolve) => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(15_000)
      expect(await outcome).toMatchObject({ error: { name: 'OutboundFetchError', code: 'deadline' } })
    } finally {
      vi.useRealTimers()
    }
  })
})
