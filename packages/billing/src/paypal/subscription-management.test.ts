import { describe, expect, it, vi } from 'vitest'
import { PaypalProvider, isPaypalSubscriptionError } from './index.js'

const plan = 'P-' + 'A'.repeat(24)
const subscription = 'I-ABCDEF123456'
const input = { planId: plan, customId: 'account-operation-1', idempotencyKey: 'operation-1', returnUrl: 'https://app.example/approved', cancelUrl: 'https://app.example/cancelled', recurring: { currency: 'USD', amountMinor: 2500n, sequence: 1 } }
const snapshot = { id: subscription, plan_id: plan, status: 'APPROVAL_PENDING', custom_id: input.customId, quantity: '1', links: [{ rel: 'approve', href: `https://www.sandbox.paypal.com/webapps/billing/subscriptions?ba_token=BA-ABC`, method: 'GET' }] }
function setup(body: unknown, status = 200) {
  const requests: Array<{ url: string; init?: RequestInit }> = []
  const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(url), ...(init ? { init } : {}) })
    return String(url).endsWith('/oauth2/token')
      ? Response.json({ access_token: 'test-token', expires_in: 300 })
      : status === 204 ? new Response(null, { status }) : Response.json(body, { status })
  }) as unknown as typeof fetch
  const provider = new PaypalProvider({ clientId: 'test-id', clientSecret: 'test-secret', webhookId: 'test-webhook', apiBaseUrl: 'https://api-m.sandbox.paypal.com', fetch: fetcher })
  return { provider, requests }
}

describe('PayPal subscription management', () => {
  it('creates approval checkout with stable request ID and exact recurring override without inventing paid evidence', async () => {
    const { provider, requests } = setup(snapshot, 201)
    const result = await provider.createSubscription(input)
    expect(result).toMatchObject({ id: subscription, state: 'APPROVAL_PENDING', customId: input.customId })
    expect(result.lastPayment).toBeUndefined()
    expect(result.approvalUrl).toContain('www.sandbox.paypal.com')
    const request = requests.at(-1)!
    expect(new Headers(request.init?.headers).get('PayPal-Request-Id')).toBe('operation-1')
    expect(JSON.parse(String(request.init?.body))).toMatchObject({ plan_id: plan, custom_id: input.customId,
      plan: { billing_cycles: [{ sequence: 1, pricing_scheme: { fixed_price: { currency_code: 'USD', value: '25.00' } } }] } })
    expect(request.init?.redirect).toBe('manual')
  })
  it('recovers checkout approval from an existing resource without another create', async () => {
    const { provider, requests } = setup(snapshot)
    expect((await provider.getSubscription(subscription)).approvalUrl).toContain('ba_token=')
    expect(requests.at(-1)?.init?.method).toBe('GET')
    expect(requests.filter(item => item.url.endsWith('/v1/billing/subscriptions'))).toHaveLength(0)
  })
  it('reads last payment and next billing time without leaking subscriber identity', async () => {
    const { provider } = setup({ ...snapshot, status: 'ACTIVE', subscriber: { email_address: 'private@example.test' }, billing_info: {
      next_billing_time: '2026-10-09T00:00:00Z', last_payment: { time: '2026-09-09T00:00:00Z', amount: { currency_code: 'USD', value: '25.00' } }, outstanding_balance: { currency_code: 'USD', value: '0.00' },
    } })
    const result = await provider.getSubscription(subscription)
    expect(result.lastPayment?.amount).toEqual({ currency: 'USD', amountMinor: 2500n })
    expect(result.nextBillingAt).toBe('2026-10-09T00:00:00.000Z')
    expect(result).not.toHaveProperty('subscriber')
    const withPlan = await setup({ ...snapshot, plan: { billing_cycles: [{ sequence: 1, tenure_type: 'REGULAR', pricing_scheme: { fixed_price: { currency_code: 'USD', value: '25.00' } } }] } }).provider.getSubscription(subscription)
    expect(withPlan.recurringPrices).toEqual([{ sequence: 1, price: { currency: 'USD', amountMinor: 2500n } }])
  })
  it('revises recurring price with explicit consent and no implicit settlement', async () => {
    // The link of PayPal's own example for this answer.
    const approvalUrl = 'https://www.sandbox.paypal.com/webapps/billing/subscriptions/update?ba_token=BA-2M539689T3856352J'
    const { provider, requests } = setup({ plan_id: plan, links: [{ href: approvalUrl, rel: 'approve', method: 'GET' }] })
    await expect(provider.reviseSubscription({ ...input, subscriptionId: subscription })).resolves.toEqual({ approvalUrl })
    expect(requests.at(-1)?.url).toMatch(/\/revise$/)
  })
  it('says that a change needs no approval when PayPal has no link', async () => {
    await expect(setup({ plan_id: plan, links: [{ rel: 'self', href: 'https://api-m.sandbox.paypal.com/' }] }).provider
      .reviseSubscription({ ...input, subscriptionId: subscription })).resolves.toEqual({})
  })
  it.each([
    ['approval URL', [{ rel: 'approve', href: 'https://www.sandbox.paypal.com/another/page?ba_token=BA-ABC' }]],
    ['approval URL', [{ rel: 'approve', href: 'https://paypal.com.example.test/webapps/billing/subscriptions/update?ba_token=BA-ABC' }]],
    ['approval URL', [{ rel: 'approve' }]],
    ['approval token', [{ rel: 'approve', href: 'https://www.sandbox.paypal.com/webapps/billing/subscriptions/update' }]],
    ['approval link', [snapshot.links[0], snapshot.links[0]]],
    ['approval links', 'none'],
  ])('returns an accepted change without a link when it does not know the %s', async (approvalProblem, links) => {
    const { provider, requests } = setup({ plan_id: plan, links })
    await expect(provider.reviseSubscription({ ...input, subscriptionId: subscription })).resolves.toEqual({ approvalProblem })
    expect(requests.filter(item => item.url.endsWith('/revise'))).toHaveLength(1)
  })
  it('still throws when PayPal refuses a change', async () => {
    await expect(setup({ name: 'UNPROCESSABLE_ENTITY' }, 422).provider.reviseSubscription({ ...input, subscriptionId: subscription }))
      .rejects.toMatchObject({ code: 'PAYPAL_SUBSCRIPTION_REQUEST_FAILED' })
  })
  it('returns exact gross transaction amounts and refuses incomplete result sets', async () => {
    const body = { transactions: [{ id: 'SALE123', status: 'COMPLETED', time: '2026-09-09T00:00:00Z', amount_with_breakdown: { gross_amount: { currency_code: 'USD', value: '20.01' } } }], total_items: 1, total_pages: 1 }
    const query = { subscriptionId: subscription, startAt: '2026-09-01T00:00:00Z', endAt: '2026-09-30T00:00:00Z' }
    expect((await setup(body).provider.listSubscriptionTransactions(query))[0]?.gross.amountMinor).toBe(2001n)
    await expect(setup({ ...body, total_pages: 2 }).provider.listSubscriptionTransactions(query)).rejects.toMatchObject({ code: 'PAYPAL_SUBSCRIPTION_INVALID_RESPONSE' })
  })
  it.each([['JPY', 2500n, '2500'], ['HUF', 120000n, '1200'], ['TWD', 30000n, '300']])('sends and reads a price in %s, which PayPal takes without decimals', async (currency, amountMinor, value) => {
    const { provider, requests } = setup({ ...snapshot, billing_info: { last_payment: { time: '2026-09-09T00:00:00Z', amount: { currency_code: currency, value } } } })
    const created = await provider.createSubscription({ ...input, recurring: { currency, amountMinor, sequence: 1 } })
    expect(JSON.parse(String(requests.at(-1)?.init?.body))).toMatchObject({ plan: { billing_cycles: [{ pricing_scheme: { fixed_price: { currency_code: currency, value } } }] } })
    expect(created.lastPayment?.amount).toEqual({ currency, amountMinor })
    expect((await provider.getSubscription(subscription)).lastPayment?.amount).toEqual({ currency, amountMinor })
  })
  it('rejects bad IDs/URLs/currency/amount before any network call', async () => {
    for (const patch of [{ planId: '../other' }, { returnUrl: 'http://app.example/' }, { cancelUrl: 'https://user:secret@app.example/' }, { recurring: { ...input.recurring, amountMinor: 0n } }, { recurring: { ...input.recurring, currency: 'ISK' } }, { recurring: { ...input.recurring, currency: 'HUF', amountMinor: 120001n } }]) {
      const { provider, requests } = setup(snapshot)
      await expect(provider.createSubscription({ ...input, ...patch })).rejects.toMatchObject({ code: 'PAYPAL_SUBSCRIPTION_INVALID_INPUT' })
      expect(requests).toHaveLength(0)
    }
  })
  it('rejects a forged approval URL, wrong subscription identity and impossible payment date', async () => {
    await expect(setup({ ...snapshot, custom_id: 'wrong-operation' }).provider.createSubscription(input)).rejects.toMatchObject({ code: 'PAYPAL_SUBSCRIPTION_INVALID_RESPONSE' })
    await expect(setup({ ...snapshot, links: [{ rel: 'approve', href: 'https://paypal.com.attacker.test/' }] }).provider.createSubscription(input)).rejects.toMatchObject({ code: 'PAYPAL_SUBSCRIPTION_INVALID_RESPONSE' })
    await expect(setup({ ...snapshot, id: 'I-WRONG1234567' }).provider.getSubscription(subscription)).rejects.toMatchObject({ code: 'PAYPAL_SUBSCRIPTION_INVALID_RESPONSE' })
    await expect(setup({ ...snapshot, billing_info: { next_billing_time: '2026-02-30T00:00:00Z' } }).provider.getSubscription(subscription)).rejects.toMatchObject({ code: 'PAYPAL_SUBSCRIPTION_INVALID_RESPONSE' })
  })
  it('suspends, activates and cancels without making a paid-access decision', async () => {
    for (const action of ['suspend','activate','cancel'] as const) {
      const { provider, requests } = setup(undefined, 204)
      await provider[`${action}Subscription`]({ subscriptionId: subscription, reason: 'Customer requested change', idempotencyKey: `change-${action}` })
      expect(requests.at(-1)?.url).toBe(`https://api-m.sandbox.paypal.com/v1/billing/subscriptions/${subscription}/${action}`)
      expect(new Headers(requests.at(-1)?.init?.headers).get('PayPal-Request-Id')).toBe(`change-${action}`)
    }
    const { provider, requests } = setup(undefined, 204)
    await expect(provider.cancelSubscription({ subscriptionId: '../bad', reason: 'x', idempotencyKey: 'x' })).rejects.toMatchObject({ code: 'PAYPAL_SUBSCRIPTION_INVALID_INPUT' })
    expect(requests).toHaveLength(0)
  })
  it('exposes a structural error guard and excludes provider body from errors', async () => {
    try { await setup({ private: 'must-not-leak' }, 422).provider.createSubscription(input); throw new Error('expected failure') }
    catch (error) { expect(isPaypalSubscriptionError(error)).toBe(true); expect(String(error)).not.toContain('must-not-leak') }
    expect(isPaypalSubscriptionError({ code: 'PAYPAL_SUBSCRIPTION_INVALID_INPUT', message: 'field' })).toBe(true)
    expect(isPaypalSubscriptionError(null)).toBe(false)
  })
})
