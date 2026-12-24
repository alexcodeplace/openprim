import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebhookVerificationError } from '../errors.js'
import { PaypalClient } from './client.js'
import { paypalHolds } from './holds.js'
import { type PaypalProvider, type PaypalCreds, paypal } from './index.js'
import { paypalSaved } from './saved.js'
import { decimalToMinorUnits, minorUnitsToDecimal, PaypalPayloadError } from './types.js'

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

/** The custom_id a refund with this key carries. */
const reference = (refundKey: string) => createHash('sha256').update(refundKey).digest('hex')

function textResponse(status: number, body: string): Response {
  return new Response(body, { status })
}

function createWebhookHeaders(overrides: Record<string, string> = {}): Headers {
  return new Headers({
    'paypal-auth-algo': 'SHA256withRSA',
    'paypal-cert-url': 'https://api-m.paypal.com/v1/notifications/certs/CERT-1',
    'paypal-transmission-id': 'transmission-1',
    'paypal-transmission-sig': 'c2lnbmF0dXJl',
    'paypal-transmission-time': new Date().toISOString(),
    ...overrides,
  })
}

function createProvider(
  fetchImpl: typeof fetch,
  subtleOverrides: Partial<SubtleCrypto> = {},
): PaypalProvider {
  vi.stubGlobal('crypto', {
    subtle: {
      digest: crypto.subtle.digest.bind(crypto.subtle),
      importKey: vi.fn(async () => ({ key: 'paypal-cert' } as unknown as CryptoKey)),
      verify: vi.fn(async () => true),
      ...subtleOverrides,
    } satisfies Partial<SubtleCrypto>,
  })

  return paypal({
    clientId: 'client-id',
    clientSecret: 'client-secret',
    webhookId: 'wh_123',
    fetch: fetchImpl,
  } satisfies PaypalCreds)
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('billing/paypal', () => {
  it('throws WebhookVerificationError for an invalid webhook signature', async () => {
    const fetchMock = vi.fn(async () =>
      textResponse(
        200,
        ['-----BEGIN PUBLIC KEY-----', 'AA==', '-----END PUBLIC KEY-----'].join('\n'),
      ),
    ) as unknown as typeof fetch
    const provider = createProvider(fetchMock, {
      verify: vi.fn(async () => false),
    })
    const headers = createWebhookHeaders()
    const rawBody = JSON.stringify({
      id: 'WH-BAD-1',
      event_type: 'PAYMENT.SALE.COMPLETED',
      resource: {
        id: 'SALE-1',
        billing_agreement_id: 'I-SUBSCRIPTION-1',
        amount: { total: '12.00', currency: 'USD' },
        billing_period: { start_date: '2026-07-01T00:00:00Z' },
      },
    })

    await expect(provider.parseWebhook(rawBody, headers)).rejects.toBeInstanceOf(
      WebhookVerificationError,
    )
  })

  it('returns the caller refundKey unchanged from refund()', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/v1/oauth2/token')) {
        return jsonResponse(200, { access_token: 'access-token' })
      }
      if (url.endsWith('/v2/payments/captures/CAPTURE-1')) {
        return jsonResponse(200, {
          id: 'CAPTURE-1',
          custom_id: 'subscription-charge-key',
          invoice_id: 'subscription-charge-key',
          amount: { currency_code: 'USD', value: '12.00' },
        })
      }
      if (url.endsWith('/v2/payments/captures/CAPTURE-1/refund') && init?.method === 'POST') {
        return jsonResponse(201, {
          id: 'RFND-1',
          status: 'COMPLETED',
          amount: { currency_code: 'USD', value: '12.00' },
        })
      }
      throw new Error(`unexpected fetch ${url}`)
    }) as unknown as typeof fetch
    const provider = createProvider(fetchMock)

    const result = await provider.refund({
      refundKey: 'refund-key-input',
      chargeKey: 'subscription-charge-key',
      refundId: 'r', providerChargeId: 'CAPTURE-1',
      amount: 1200n, currency: 'USD',
    })

    expect(result).toMatchObject({
      kind: 'refunded',
      refundKey: 'refund-key-input',
      chargeKey: 'subscription-charge-key',
      providerRef: 'RFND-1',
      amount: 1200n,
    })
  })

  it.each([
    ['FAILED', 'throws'], ['CANCELLED', 'throws'], ['DENIED', 'throws'], ['PENDING', 'pending'], ['A_FUTURE_STATUS', 'pending'],
  ])('a refund with status %s: %s', async (status, expected) => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/v1/oauth2/token')) return jsonResponse(200, { access_token: 'access-token' })
      if (init?.method === 'POST') return jsonResponse(201, { id: 'RFND-1', status })
      return jsonResponse(200, { id: 'CAPTURE-1', amount: { currency_code: 'USD', value: '12.00' } })
    }) as unknown as typeof fetch
    const refund = createProvider(fetchMock).refund({ refundKey: 'k', chargeKey: 'CAPTURE-1', refundId: 'r', providerChargeId: 'CAPTURE-1', amount: 1200n, currency: 'USD' })
    if (expected === 'throws') await expect(refund).rejects.toMatchObject({ code: 'REFUND_FAILED', context: { status } })
    else await expect(refund).resolves.toEqual({ kind: 'pending' })
  })

  it.each(['', '../x', 'I-1/x', 'I-1?x=1', 'I-1#', '%2e%2e', 'x'.repeat(129)])('refuses the ID %j before calling PayPal', async (id) => {
    const fetchMock = vi.fn()
    const provider = createProvider(fetchMock as unknown as typeof fetch)
    const invalid = { code: 'INVALID_REQUEST' }
    const badSubscription = { code: 'PAYPAL_SUBSCRIPTION_INVALID_INPUT' }
    await expect(provider.cancelSubscription({ subscriptionId: id, reason: 'Moved away', idempotencyKey: 'k' })).rejects.toMatchObject(badSubscription)
    await expect(provider.getSubscription(id)).rejects.toMatchObject(badSubscription)
    await expect(provider.refund({ refundKey: 'k', chargeKey: 'c', refundId: 'r', providerChargeId: id, amount: 100n, currency: 'USD' })).rejects.toMatchObject(invalid)
    expect(fetchMock.mock.calls.filter(([url]) => !String(url).endsWith('/v1/oauth2/token'))).toEqual([])
  })

  describe('the payment of a refund', () => {
    const refund = async (capture: Record<string, unknown>, chargeKey: string, more: { madeElsewhere?: boolean; providerChargeId?: string } = {}) => {
      const sent: string[] = []
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.endsWith('/v1/oauth2/token')) return jsonResponse(200, { access_token: 'access-token' })
        if (init?.method !== 'POST') return jsonResponse(200, { id: 'CAPTURE-1', amount: { currency_code: 'USD', value: '12.00' }, ...capture })
        sent.push(url)
        return jsonResponse(201, { id: 'RFND-1', status: 'COMPLETED', amount: { currency_code: 'USD', value: '12.00' } })
      }) as unknown as typeof fetch
      const request = { refundKey: 'k', chargeKey, refundId: 'r', providerChargeId: 'CAPTURE-1', amount: 1200n, currency: 'USD', ...more }
      const kind = await createProvider(fetchMock).refund(request).then((result) => result.kind, (error: { code?: string }) => error.code)
      return [kind, sent.length]
    }
    const named = (key: string) => ({ custom_id: key, invoice_id: key })

    it.each([
      ['of the charge', named('order-1'), 'order-1'],
      ['that PayPal names with custom_id alone', { custom_id: 'order-1' }, 'order-1'],
      ['that PayPal names with invoice_id alone', { invoice_id: 'order-1' }, 'order-1'],
      ['that the caller names instead of the charge', named('order-1'), 'CAPTURE-1'],
      ['of another system that the caller names', { custom_id: 'cart-5', invoice_id: 'INV-7' }, 'CAPTURE-1'],
    ])('can be one %s', async (_name, capture, chargeKey) => {
      expect(await refund(capture, chargeKey)).toEqual(['refunded', 1])
    })

    it.each([
      ['both names', named('order-2')],
      ['custom_id', { custom_id: 'order-2' }],
      ['invoice_id', { invoice_id: 'order-2' }],
      ['one of two names', { custom_id: 'order-1', invoice_id: 'order-2' }],
    ])('is refused when %s say another charge, and nothing is sent', async (_name, capture) => {
      expect(await refund(capture, 'order-1')).toEqual(['INVALID_REQUEST', 0])
      expect(await refund(capture, 'order-1', { madeElsewhere: true })).toEqual(['INVALID_REQUEST', 0])
    })

    it('needs a word from the app when PayPal names no charge', async () => {
      expect(await refund({}, 'order-1')).toEqual(['INVALID_REQUEST', 0])
      expect(await refund({}, 'order-1', { madeElsewhere: true })).toEqual(['refunded', 1])
    })

    it('has to be named', async () => {
      expect(await refund(named('order-1'), 'order-1', { providerChargeId: '' })).toEqual(['INVALID_REQUEST', 0])
    })
  })

  it('confirms a completed refund when PayPal answers without the amount', async () => {
    let asked: Headers | undefined
    let sent: { custom_id?: string } = {}
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/v1/oauth2/token')) return jsonResponse(200, { access_token: 'access-token' })
      if (url.endsWith('/v2/payments/captures/CAPTURE-1')) {
        return jsonResponse(200, { id: 'CAPTURE-1', amount: { currency_code: 'USD', value: '12.00' } })
      }
      if (url.endsWith('/refund') && init?.method === 'POST') {
        asked = new Headers(init.headers)
        sent = JSON.parse(String(init.body))
        return jsonResponse(201, { id: 'RFND-1', status: 'COMPLETED' })
      }
      if (url.endsWith('/v2/payments/refunds/RFND-1')) {
        return jsonResponse(200, { id: 'RFND-1', status: 'COMPLETED', amount: { currency_code: 'USD', value: '12.00' } })
      }
      throw new Error(`unexpected fetch ${url}`)
    }) as unknown as typeof fetch
    await expect(createProvider(fetchMock).refund({ refundKey: 'refund:order%3A1', chargeKey: 'CAPTURE-1', refundId: 'r', providerChargeId: 'CAPTURE-1', amount: 1200n, currency: 'USD' }))
      .resolves.toMatchObject({ kind: 'refunded', providerRef: 'RFND-1', amount: 1200n, currency: 'USD' })
    expect(asked?.get('Prefer')).toBe('return=representation')
    expect(sent.custom_id).toBe(reference('refund:order%3A1'))
    // The format PayPal documents for this field in its answers.
    expect(sent.custom_id).toMatch(/^[A-Za-z0-9_.,-]{1,127}$/)
  })

  describe('a refund that PayPal answers with 422', () => {
    const ask = { refundKey: 'refund:1', chargeKey: 'c', refundId: 'x', providerChargeId: 'CAPTURE-1', amount: 1200n, currency: 'USD' }
    function refusing(refunds: unknown[] | null, status = 422) {
      return createProvider(vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.endsWith('/v1/oauth2/token')) return jsonResponse(200, { access_token: 'access-token' })
        if (init?.method === 'POST') return jsonResponse(status, { name: 'REFUSED', details: [{ issue: 'REFUND_AMOUNT_EXCEEDED' }] })
        if (url.endsWith('/v2/checkout/orders/ORDER-1')) return jsonResponse(200, { id: 'ORDER-1', purchase_units: [{ payments: { refunds } }] })
        return jsonResponse(200, { id: 'CAPTURE-1', custom_id: 'c', invoice_id: 'c', amount: { currency_code: 'USD', value: '12.00' }, ...(refunds ? { supplementary_data: { related_ids: { order_id: 'ORDER-1' } } } : {}) })
      }) as unknown as typeof fetch)
    }

    it('is over, because PayPal sent nothing', async () => {
      await expect(refusing([{ id: 'OTHER', status: 'COMPLETED', amount: { currency_code: 'USD', value: '1.00' } }]).refund(ask))
        .rejects.toMatchObject({ code: 'REFUND_FAILED', context: { chargeKey: 'c', providerRef: 'CAPTURE-1', status: 'REFUND_AMOUNT_EXCEEDED' } })
    })

    it('is the refund that an earlier request made', async () => {
      const made = { id: 'RFND-1', status: 'COMPLETED', custom_id: reference('refund:1'), amount: { currency_code: 'USD', value: '12.00' } }
      await expect(refusing([made]).refund(ask)).resolves.toMatchObject({ kind: 'refunded', providerRef: 'RFND-1', amount: 1200n, currency: 'USD' })
    })

    it('stays open when PayPal does not say what it made, and after any other status', async () => {
      await expect(refusing(null).refund(ask)).rejects.toMatchObject({ name: 'PaypalApiError', status: 422 })
      await expect(refusing([], 409).refund(ask)).rejects.toMatchObject({ name: 'PaypalApiError', status: 409 })
    })
  })

  describe('reconcileRefund', () => {
    const request = { providerChargeId: 'CAPTURE-1', amountMinor: 1200n, currency: 'ILS', refundKey: 'staff-refund:1' }
    const refund = (over: Record<string, unknown> = {}) =>
      ({ id: 'RFND-1', status: 'COMPLETED', custom_id: reference('staff-refund:1'), amount: { currency_code: 'ILS', value: '12.00' }, ...over })
    function lookup(refunds: unknown[], related: unknown = { related_ids: { order_id: 'ORDER-1' } }) {
      const calls: string[] = []
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.endsWith('/v1/oauth2/token')) return jsonResponse(200, { access_token: 'access-token' })
        calls.push((init?.method ?? 'GET') + ' ' + new URL(url).pathname)
        if (url.endsWith('/v2/payments/captures/CAPTURE-1')) {
          return jsonResponse(200, { id: 'CAPTURE-1', amount: { currency_code: 'ILS', value: '50.00' }, supplementary_data: related })
        }
        if (url.endsWith('/v2/checkout/orders/ORDER-1')) {
          return jsonResponse(200, { id: 'ORDER-1', purchase_units: [{ payments: { captures: [], refunds } }] })
        }
        throw new Error(`unexpected fetch ${url}`)
      }) as unknown as typeof fetch
      return { provider: createProvider(fetchMock), calls }
    }

    it('confirms the refund made under the same key, and only reads', async () => {
      const { provider, calls } = lookup([refund({ id: 'OTHER', custom_id: reference('staff-refund:2') }), refund()])
      await expect(provider.reconcileRefund(request)).resolves.toEqual({
        kind: 'confirmed', providerRefundId: 'RFND-1', amountMinor: 1200n, currency: 'ILS',
      })
      expect(calls).toEqual(['GET /v2/payments/captures/CAPTURE-1', 'GET /v2/checkout/orders/ORDER-1'])
    })

    it.each([
      ['no refund', []],
      ['a refund without a key', [{ id: 'RFND-1', status: 'COMPLETED', amount: { currency_code: 'ILS', value: '12.00' } }]],
      ['two refunds under one key', [refund(), refund({ id: 'RFND-2' })]],
      ['another amount', [refund({ amount: { currency_code: 'ILS', value: '11.00' } })]],
      ['another currency', [refund({ amount: { currency_code: 'USD', value: '12.00' } })]],
      ['a refund still pending', [refund({ status: 'PENDING' })]],
    ])('stays unknown for %s, and sends nothing', async (_name, refunds) => {
      const { provider, calls } = lookup(refunds)
      await expect(provider.reconcileRefund(request)).resolves.toEqual({ kind: 'pending_or_unknown' })
      expect(calls.every((call) => call.startsWith('GET '))).toBe(true)
    })

    it('stays unknown when PayPal does not name the order', async () => {
      const { provider, calls } = lookup([refund()], null)
      await expect(provider.reconcileRefund(request)).resolves.toEqual({ kind: 'pending_or_unknown' })
      expect(calls).toEqual(['GET /v2/payments/captures/CAPTURE-1'])
    })

    it('reports a refund PayPal refused', async () => {
      const { provider } = lookup([refund({ status: 'FAILED' })])
      await expect(provider.reconcileRefund(request)).resolves.toEqual({ kind: 'definite_failure', code: 'FAILED' })
    })
  })

  it('converts amounts by currency', () => {
    expect(minorUnitsToDecimal(500n, 'JPY')).toBe('500')
    expect(minorUnitsToDecimal(1205n, 'USD')).toBe('12.05')
    expect(minorUnitsToDecimal(120000n, 'HUF')).toBe('1200')
    expect(() => minorUnitsToDecimal(120001n, 'HUF')).toThrow(PaypalPayloadError)
    for (const currency of ['ISK', 'UGX', 'KWD']) expect(() => minorUnitsToDecimal(5000n, currency)).toThrow(`no payments in ${currency}`)
    const provider = createProvider(vi.fn<typeof fetch>())
    expect(() => provider.checkAmount(120001n, 'HUF')).toThrow(PaypalPayloadError)
    expect(() => provider.checkAmount(120000n, 'HUF')).not.toThrow()
    expect(decimalToMinorUnits('500', 'JPY')).toBe(500n)
    expect(() => decimalToMinorUnits('500.5', 'JPY')).toThrow(PaypalPayloadError)
    expect(decimalToMinorUnits('-12.5', 'USD')).toBe(-1250n)
    expect(decimalToMinorUnits('12.050', null)).toBe(1205n)
  })

  it('refunds a recurring sale by its sale endpoint with exact partial amount and stable ID', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/v1/oauth2/token')) return jsonResponse(200, { access_token: 'access-token' })
      if (url.endsWith('/v1/payments/sale/SALE-1/refund') && init?.method === 'POST')
        return jsonResponse(201, { id: 'REFUND-1', state: 'completed', amount: { total: '3.25', currency: 'USD' } })
      throw new Error(`unexpected fetch ${url}`)
    }) as unknown as typeof fetch
    const provider = createProvider(fetchMock)
    await expect(provider.refundSale({ providerChargeId: 'SALE-1', amountMinor: 325n,
      currency: 'USD', refundKey: 'staff-refund-1' })).resolves.toEqual({ kind: 'confirmed',
      providerRefundId: 'REFUND-1', amountMinor: 325n, currency: 'USD', refundKey: 'refund:SALE-1:REFUND-1' })
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/v1/payments/sale/SALE-1/refund'),
      expect.objectContaining({ redirect: 'manual', headers: expect.objectContaining({ 'PayPal-Request-Id': 'staff-refund-1' }),
        body: JSON.stringify({ amount: { total: '3.25', currency: 'USD' }, invoice_number: 'staff-refund-1' }) }))
    // PayPal documents letters and digits for this field, so a key with other characters stays out of it.
    await provider.refundSale({ providerChargeId: 'SALE-1', amountMinor: 325n, currency: 'USD', refundKey: 'staff:refund.2' })
    expect(fetchMock).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ body: JSON.stringify({ amount: { total: '3.25', currency: 'USD' } }) }))
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining('/v2/payments/captures/SALE-1'), expect.anything())
  })

  it.each([
    ['JPY', 1200n, '1200'], ['HUF', 120_000n, '1200'], ['TWD', 120_000n, '1200'], ['CHF', 120_000n, '1200.00'],
  ])('refunds a recurring sale in %s, as a subscription can be paid in it', async (currency, amountMinor, total) => {
    const sent: unknown[] = []
    const fetchMock = async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/v1/oauth2/token')) return jsonResponse(200, { access_token: 'access-token' })
      const { amount } = JSON.parse(String(init?.body)) as { amount: unknown }
      sent.push(amount)
      return jsonResponse(201, { id: 'REFUND-1', state: 'completed', amount })
    }
    await expect(createProvider(fetchMock as unknown as typeof fetch).refundSale({ providerChargeId: 'SALE-1', amountMinor, currency, refundKey: 'staff-refund-1' }))
      .resolves.toMatchObject({ kind: 'confirmed', amountMinor, currency })
    expect(sent).toEqual([{ total, currency }])
  })

  it('confirms a refund of a recurring sale when PayPal writes its amount with a minus', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => String(input).endsWith('/v1/oauth2/token')
      ? jsonResponse(200, { access_token: 'access-token' })
      : jsonResponse(201, { id: 'REFUND-1', state: 'completed', amount: { total: '-3.25', currency: 'USD' } }))
    await expect(createProvider(fetchMock as unknown as typeof fetch).refundSale({ providerChargeId: 'SALE-1', amountMinor: 325n, currency: 'USD', refundKey: 'staff-refund-1' }))
      .resolves.toMatchObject({ kind: 'confirmed', providerRefundId: 'REFUND-1', amountMinor: 325n })
  })

  it('keeps ambiguous or mismatched completed sale refunds unknown and refuses invalid input before I/O', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/v1/oauth2/token')) return jsonResponse(200, { access_token: 'access-token' })
      return jsonResponse(201, { id: 'REFUND-1', state: 'completed', amount: { total: '9.00', currency: 'USD' } })
    })
    const provider = createProvider(fetchMock as unknown as typeof fetch)
    const request = { providerChargeId: 'SALE-1', amountMinor: 325n, currency: 'USD', refundKey: 'staff-refund-1' }
    await expect(provider.refundSale(request)).resolves.toEqual({ kind: 'pending_or_unknown' })
    fetchMock.mockRejectedValueOnce(new Error('network outcome unknown'))
    await expect(provider.refundSale(request)).resolves.toEqual({ kind: 'pending_or_unknown' })
    const calls = fetchMock.mock.calls.length
    for (const wrong of [{ currency: 'KWD' }, { currency: 'usd' }, { currency: 'HUF' }, { currency: 'TWD' }, { amountMinor: 0n }]) {
      await expect(provider.refundSale({ ...request, ...wrong })).resolves.toEqual({ kind: 'definite_failure', code: 'INVALID_INPUT' })
    }
    await expect(provider.refundSale({ ...request, providerChargeId: '../CAPTURE' })).resolves.toEqual({ kind: 'definite_failure', code: 'INVALID_INPUT' })
    await expect(provider.refundSale({ ...request, refundKey: 'x'.repeat(39) })).resolves.toEqual({ kind: 'definite_failure', code: 'INVALID_INPUT' })
    expect(fetchMock).toHaveBeenCalledTimes(calls)
  })

  it('requires completed sale facts, real refund ID and matching sale identity', async () => {
    let response: unknown = { id: 'REFUND-1', state: 'pending', amount: { total: '3.25', currency: 'USD' } }
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => String(input).endsWith('/v1/oauth2/token')
      ? jsonResponse(200, { access_token: 'access-token' }) : jsonResponse(201, response))
    const provider = createProvider(fetchMock as unknown as typeof fetch)
    const request = { providerChargeId: 'SALE-1', amountMinor: 325n, currency: 'USD', refundKey: 'staff-refund-1' }
    await expect(provider.refundSale(request)).resolves.toEqual({ kind: 'pending_or_unknown' })
    response = { id: 'REFUND-1', amount: { total: '3.25', currency: 'USD' } }
    await expect(provider.refundSale(request)).resolves.toEqual({ kind: 'pending_or_unknown' })
    response = { state: 'completed', amount: { total: '3.25', currency: 'USD' } }
    await expect(provider.refundSale(request)).resolves.toEqual({ kind: 'pending_or_unknown' })
    response = { id: 'REFUND-1', state: 'completed', sale_id: 'OTHER-SALE', amount: { total: '3.25', currency: 'USD' } }
    await expect(provider.refundSale(request)).resolves.toEqual({ kind: 'pending_or_unknown' })
    response = { id: 'REFUND-1', state: 'completed', amount: { total: '3.25', currency: 42 } }
    await expect(provider.refundSale(request)).resolves.toEqual({ kind: 'pending_or_unknown' })
  })

  it('never posts a capture refund without currency and keeps bad completed facts unknown', async () => {
    let capture: unknown = { id: 'CAPTURE-1', amount: { value: '12.00' } }
    let refund: unknown = { id: 'REFUND-1', status: 'COMPLETED', amount: { currency_code: 'USD', value: '11.00' } }
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/v1/oauth2/token')) return jsonResponse(200, { access_token: 'access-token' })
      if (url.endsWith('/v2/payments/captures/CAPTURE-1')) return jsonResponse(200, capture)
      if (url.endsWith('/v2/payments/captures/CAPTURE-1/refund')) return jsonResponse(201, refund)
      throw new Error(`unexpected fetch ${url}`)
    })
    const provider = createProvider(fetchMock as unknown as typeof fetch)
    const request = { providerChargeId: 'CAPTURE-1', amountMinor: 1200n, currency: 'USD', refundKey: 'staff-refund-1' }
    await expect(provider.reconcileRefund(request)).resolves.toEqual({ kind: 'pending_or_unknown' })
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/refund'))).toHaveLength(0)
    capture = { id: 'CAPTURE-1', amount: { currency_code: 'USD', value: '12.00' } }
    await expect(provider.reconcileRefund(request)).resolves.toEqual({ kind: 'pending_or_unknown' })
    refund = { id: 'REFUND-1', status: 'COMPLETED', amount: { currency_code: 'EUR', value: '12.00' } }
    await expect(provider.reconcileRefund(request)).resolves.toEqual({ kind: 'pending_or_unknown' })
    refund = { status: 'COMPLETED', amount: { currency_code: 'USD', value: '12.00' } }
    await expect(provider.reconcileRefund(request)).resolves.toEqual({ kind: 'pending_or_unknown' })
    refund = { id: 'REFUND-1', amount: { currency_code: 'USD', value: '12.00' } }
    await expect(provider.reconcileRefund(request)).resolves.toEqual({ kind: 'pending_or_unknown' })
  })

  it('threads currency through settled charges and refunds', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/v1/oauth2/token')) {
        return jsonResponse(200, { access_token: 'access-token' })
      }
      if (url.endsWith('/v2/checkout/orders') && init?.method === 'POST') {
        return jsonResponse(201, {
          id: 'ORDER-1',
          purchase_units: [
            {
              payments: {
                captures: [
                  {
                    id: 'CAPTURE-1',
                    status: 'COMPLETED',
                    amount: { currency_code: 'ILS', value: '10.00' },
                  },
                ],
              },
            },
          ],
        })
      }
      if (url.endsWith('/v2/payments/captures/CAPTURE-1')) {
        return jsonResponse(200, {
          id: 'CAPTURE-1',
          amount: { currency_code: 'ILS', value: '10.00' },
        })
      }
      if (url.endsWith('/v2/payments/captures/CAPTURE-1/refund') && init?.method === 'POST') {
        return jsonResponse(201, {
          id: 'RFND-1',
          status: 'COMPLETED',
          amount: { currency_code: 'ILS', value: '10.00' },
        })
      }
      throw new Error(`unexpected fetch ${url}`)
    }) as unknown as typeof fetch
    const provider = createProvider(fetchMock)

    await expect(
      provider.charge({
        chargeKey: 'charge-key',
        amount: 1000n,
        currency: 'ILS',
      }),
    ).resolves.toMatchObject({ kind: 'settled', amount: 1000n, currency: 'ILS' })
    await expect(
      provider.refund({
        refundKey: 'refund-key-input',
        chargeKey: 'CAPTURE-1',
        refundId: 'r', providerChargeId: 'CAPTURE-1',
        amount: 1000n, currency: 'ILS',
      }),
    ).resolves.toMatchObject({ kind: 'refunded', amount: 1000n, currency: 'ILS' })
  })

  it('rejects non-positive request amounts before calling PayPal', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('PayPal should not be called for invalid amounts')
    }) as unknown as typeof fetch
    const provider = createProvider(fetchMock)

    await expect(
      provider.charge({
        chargeKey: 'charge-key',
        amount: 0n,
        currency: 'USD',
      }),
    ).rejects.toThrow(/positive/i)
    await expect(
      provider.refund({
        refundKey: 'refund-key',
        chargeKey: 'charge-key',
        refundId: 'r', providerChargeId: 'CAPTURE-1',
        amount: -1n, currency: 'USD',
      }),
    ).rejects.toThrow(/positive/i)

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects generic PayPal charge keys that can collide with subscription charge keys', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('PayPal should not be called for invalid charge keys')
    }) as unknown as typeof fetch
    const provider = createProvider(fetchMock)

    await expect(
      provider.charge({
        chargeKey: 'I-SUBSCRIPTION-1:2026-07',
        amount: 1000n,
        currency: 'USD',
      }),
    ).rejects.toThrow(/chargeKey/i)

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses a charge key that is longer than PayPal takes, before the request', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    await expect(createProvider(fetchMock).charge({ chargeKey: 'k'.repeat(109), amount: 1000n, currency: 'USD' })).rejects.toThrow('at most 108 characters')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(['charge:a1b2c3d4-e5f6-4789-a012-3456789abcde', 'charge:order%3A7', 'order-1', 'k'.repeat(108)])('takes the charge key %s', async (chargeKey) => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/v1/oauth2/token')) return jsonResponse(200, { access_token: 'access-token' })
      expect(new Headers(init?.headers).get('paypal-request-id')).toBe(chargeKey)
      expect(JSON.parse(String(init?.body))).toMatchObject({ purchase_units: [{ custom_id: chargeKey, invoice_id: chargeKey }] })
      return jsonResponse(201, { id: 'ORDER1', links: [{ rel: 'approve', href: 'https://www.paypal.com/checkoutnow?token=ORDER1' }] })
    }) as unknown as typeof fetch
    await expect(createProvider(fetchMock).charge({ chargeKey, amount: 1000n, currency: 'USD' })).resolves.toMatchObject({ chargeKey, providerRef: 'ORDER1' })
  })

  it.each([
    ['paypal', (creds: PaypalCreds): Promise<unknown> => paypal(creds).charge({ chargeKey: 'order-1', amount: 1000n, currency: 'USD' })],
    ['its subscriptions', (creds: PaypalCreds): Promise<unknown> => paypal(creds).getSubscription('I-ABCDEF123456')],
    // Holds and saved cards have this client too.
    ['its client', (creds: PaypalCreds): Promise<unknown> => new PaypalClient(creds).getOrder('ORDER1')],
  ] as const)('sandbox: true sends every request of %s to the test site', async (_name, call) => {
    const asked: string[] = []
    const fetcher = (async (request: RequestInfo | URL) => {
      asked.push(new URL(String(request)).origin)
      return String(request).endsWith('/v1/oauth2/token') ? jsonResponse(200, { access_token: 'access-token' }) : jsonResponse(500, {})
    }) as typeof fetch
    await call({ clientId: 'id', clientSecret: 'secret', webhookId: 'WH1', sandbox: true, fetch: fetcher }).catch(() => undefined)
    expect(asked.length).toBeGreaterThan(1)
    expect(new Set(asked)).toEqual(new Set(['https://api-m.sandbox.paypal.com']))
  })

  it('refuses sandbox and apiBaseUrl when one says test site and the other one live', () => {
    const start = (sandbox: boolean | undefined, apiBaseUrl: string) => () => paypal({ clientId: 'id', clientSecret: 'secret', webhookId: 'WH1', sandbox, apiBaseUrl })
    for (const [sandbox, address] of [[true, 'https://api-m.paypal.com'], [true, 'https://api.paypal.com/'], [false, 'https://api-m.sandbox.paypal.com']] as const) {
      expect(start(sandbox, address)).toThrow(`sandbox: ${sandbox} and the apiBaseUrl`)
    }
    for (const [sandbox, address] of [
      [true, 'https://api-m.sandbox.paypal.com'], [false, 'https://api-m.paypal.com'], [undefined, 'https://api-m.sandbox.paypal.com'], [true, 'http://localhost:8080'],
    ] as const) expect(start(sandbox, address)).not.toThrow()
  })

  it.each(['clientId', 'clientSecret'] as const)('refuses a %s that is missing or empty, before any request', (field) => {
    for (const value of [undefined, '', ' '] as string[]) {
      const creds: PaypalCreds = { clientId: 'id', clientSecret: 'secret', webhookId: 'WH1', [field]: value }
      for (const make of [() => paypal(creds), () => paypalHolds(creds), () => paypalSaved(creds)]) {
        expect(make).toThrow(expect.objectContaining({ code: 'INVALID_REQUEST', context: { field } }))
      }
    }
  })
})
