import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebhookVerificationError } from '../errors.js'
import { PaypalProvider, type PaypalCreds } from './index.js'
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
    'paypal-transmission-time': '2026-07-04T10:00:00Z',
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

  return new PaypalProvider({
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
  it('parses a signed recurring settlement webhook with a stable chargeKey', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/certs/')) {
        return textResponse(
          200,
          ['-----BEGIN PUBLIC KEY-----', 'AA==', '-----END PUBLIC KEY-----'].join('\n'),
        )
      }
      throw new Error(`unexpected fetch ${url}`)
    }) as unknown as typeof fetch
    const provider = createProvider(fetchMock)
    const headers = createWebhookHeaders()
    const rawBody = JSON.stringify({
      id: 'WH-SETTLEMENT-1',
      event_type: 'PAYMENT.SALE.COMPLETED',
      resource: {
        id: 'SALE-1',
        billing_agreement_id: 'I-SUBSCRIPTION-1',
        create_time: '2026-07-04T10:00:00Z',
        amount: { total: '12.00', currency: 'USD' },
        billing_period: { start_date: '2026-07-01T00:00:00Z' },
      },
    })

    const event = await provider.parseWebhook(headers, rawBody)

    expect(event).toMatchObject({
      kind: 'settlement',
      eventId: 'WH-SETTLEMENT-1',
      chargeKey: 'I-SUBSCRIPTION-1:2026-07',
      providerRef: 'SALE-1',
      amount: 1200,
      currency: 'USD',
      subscriptionId: 'I-SUBSCRIPTION-1',
      period: '2026-07',
      amountMinor: 1200n,
    })
  })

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

  it('maps a refund webhook to a refund ProviderEvent', async () => {
    const fetchMock = vi.fn(async () =>
      textResponse(
        200,
        ['-----BEGIN PUBLIC KEY-----', 'AA==', '-----END PUBLIC KEY-----'].join('\n'),
      ),
    ) as unknown as typeof fetch
    const provider = createProvider(fetchMock)
    const headers = createWebhookHeaders({ 'paypal-transmission-id': 'transmission-2' })
    const rawBody = JSON.stringify({
      id: 'WH-REFUND-1',
      event_type: 'PAYMENT.SALE.REFUNDED',
      resource: {
        id: 'RFND-1',
        sale_id: 'SALE-1',
        billing_agreement_id: 'I-SUBSCRIPTION-1',
        update_time: '2026-08-04T11:00:00Z',
        amount: { total: '12.00', currency: 'USD' },
        sale: {
          billing_period: { start_date: '2026-07-01T00:00:00Z' },
        },
      },
    })

    const event = await provider.parseWebhook(rawBody, headers)

    expect(event).toMatchObject({
      kind: 'refund',
      providerChargeId: 'SALE-1',
      eventId: 'WH-REFUND-1',
      refundKey: 'refund:I-SUBSCRIPTION-1%3A2026-07:RFND-1',
      chargeKey: 'I-SUBSCRIPTION-1:2026-07',
      providerRef: 'RFND-1',
      amount: 1200,
      currency: 'USD',
    })
  })

  it('rejects webhook money values that are non-positive or too large before BigInt work', async () => {
    const fetchMock = vi.fn(async () =>
      textResponse(
        200,
        ['-----BEGIN PUBLIC KEY-----', 'AA==', '-----END PUBLIC KEY-----'].join('\n'),
      ),
    ) as unknown as typeof fetch
    const provider = createProvider(fetchMock)
    const base = {
      id: 'WH-SETTLEMENT-2',
      event_type: 'PAYMENT.SALE.COMPLETED',
      resource: {
        id: 'SALE-2',
        billing_agreement_id: 'I-SUBSCRIPTION-1',
        amount: { total: '0.00', currency: 'USD' },
        billing_period: { start_date: '2026-07-01T00:00:00Z' },
      },
    }

    await expect(
      provider.parseWebhook(
        JSON.stringify(base),
        createWebhookHeaders({ 'paypal-transmission-id': 'transmission-3' }),
      ),
    ).rejects.toThrow(/positive/i)
    await expect(
      provider.parseWebhook(
        JSON.stringify({
          ...base,
          id: 'WH-SETTLEMENT-3',
          resource: {
            ...base.resource,
            amount: { total: `${'1'.repeat(22)}.00`, currency: 'USD' },
          },
        }),
        createWebhookHeaders({ 'paypal-transmission-id': 'transmission-4' }),
      ),
    ).rejects.toThrow(/too many digits/i)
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
      refundId: 'CAPTURE-1',
      amount: 1200,
    })

    expect(result).toMatchObject({
      kind: 'refunded',
      refundKey: 'refund-key-input',
      chargeKey: 'subscription-charge-key',
      providerRef: 'RFND-1',
      amount: 1200,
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
    const refund = createProvider(fetchMock).refund({ refundKey: 'k', chargeKey: 'c', refundId: 'CAPTURE-1', amount: 1200 })
    if (expected === 'throws') await expect(refund).rejects.toMatchObject({ code: 'REFUND_FAILED', context: { status } })
    else await expect(refund).resolves.toEqual({ kind: 'pending' })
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
    await expect(createProvider(fetchMock).refund({ refundKey: 'refund:order%3A1', chargeKey: 'c', refundId: 'CAPTURE-1', amount: 1200 }))
      .resolves.toMatchObject({ kind: 'refunded', providerRef: 'RFND-1', amount: 1200, currency: 'USD' })
    expect(asked?.get('Prefer')).toBe('return=representation')
    expect(sent.custom_id).toBe(reference('refund:order%3A1'))
    // The format PayPal documents for this field in its answers.
    expect(sent.custom_id).toMatch(/^[A-Za-z0-9_.,-]{1,127}$/)
  })

  describe('a refund that PayPal answers with 422', () => {
    const ask = { refundKey: 'refund:1', chargeKey: 'c', refundId: 'x', providerChargeId: 'CAPTURE-1', amount: 1200 }
    function refusing(refunds: unknown[] | null, status = 422) {
      return createProvider(vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.endsWith('/v1/oauth2/token')) return jsonResponse(200, { access_token: 'access-token' })
        if (init?.method === 'POST') return jsonResponse(status, { name: 'REFUSED', details: [{ issue: 'REFUND_AMOUNT_EXCEEDED' }] })
        if (url.endsWith('/v2/checkout/orders/ORDER-1')) return jsonResponse(200, { id: 'ORDER-1', purchase_units: [{ payments: { refunds } }] })
        return jsonResponse(200, { id: 'CAPTURE-1', amount: { currency_code: 'USD', value: '12.00' }, ...(refunds ? { supplementary_data: { related_ids: { order_id: 'ORDER-1' } } } : {}) })
      }) as unknown as typeof fetch)
    }

    it('is over, because PayPal sent nothing', async () => {
      await expect(refusing([{ id: 'OTHER', status: 'COMPLETED', amount: { currency_code: 'USD', value: '1.00' } }]).refund(ask))
        .rejects.toMatchObject({ code: 'REFUND_FAILED', context: { chargeKey: 'c', providerRef: 'CAPTURE-1', status: 'REFUND_AMOUNT_EXCEEDED' } })
    })

    it('is the refund that an earlier request made', async () => {
      const made = { id: 'RFND-1', status: 'COMPLETED', custom_id: reference('refund:1'), amount: { currency_code: 'USD', value: '12.00' } }
      await expect(refusing([made]).refund(ask)).resolves.toMatchObject({ kind: 'refunded', providerRef: 'RFND-1', amount: 1200, currency: 'USD' })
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
    expect(minorUnitsToDecimal(500, 'JPY')).toBe('500')
    expect(minorUnitsToDecimal(1205, 'USD')).toBe('12.05')
    expect(minorUnitsToDecimal(120000, 'HUF')).toBe('1200')
    expect(() => minorUnitsToDecimal(120001, 'HUF')).toThrow(PaypalPayloadError)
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
      providerRefundId: 'REFUND-1', amountMinor: 325n, currency: 'USD' })
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/v1/payments/sale/SALE-1/refund'),
      expect.objectContaining({ redirect: 'manual', headers: expect.objectContaining({ 'PayPal-Request-Id': 'staff-refund-1' }),
        body: JSON.stringify({ amount: { total: '3.25', currency: 'USD' } }) }))
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining('/v2/payments/captures/SALE-1'), expect.anything())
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
    await expect(provider.refundSale({ ...request, currency: 'JPY' })).resolves.toEqual({ kind: 'definite_failure', code: 'INVALID_INPUT' })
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
        amount: 1000,
        currency: 'ILS',
      }),
    ).resolves.toMatchObject({ kind: 'settled', amount: 1000, currency: 'ILS' })
    await expect(
      provider.refund({
        refundKey: 'refund-key-input',
        chargeKey: 'charge-key',
        refundId: 'CAPTURE-1',
        amount: 1000,
      }),
    ).resolves.toMatchObject({ kind: 'refunded', amount: 1000, currency: 'ILS' })
  })

  it('rejects non-positive request amounts before calling PayPal', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('PayPal should not be called for invalid amounts')
    }) as unknown as typeof fetch
    const provider = createProvider(fetchMock)

    await expect(
      provider.charge({
        chargeKey: 'charge-key',
        amount: 0,
        currency: 'USD',
      }),
    ).rejects.toThrow(/positive/i)
    await expect(
      provider.refund({
        refundKey: 'refund-key',
        chargeKey: 'charge-key',
        refundId: 'CAPTURE-1',
        amount: -1,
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
        amount: 1000,
        currency: 'USD',
      }),
    ).rejects.toThrow(/chargeKey/i)

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses a charge key that is longer than PayPal takes, before the request', async () => {
    const fetchMock = vi.fn<typeof fetch>()
    await expect(createProvider(fetchMock).charge({ chargeKey: 'k'.repeat(109), amount: 1000, currency: 'USD' })).rejects.toThrow('at most 108 characters')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(['charge:a1b2c3d4-e5f6-4789-a012-3456789abcde', 'charge:order%3A7', 'order-1', 'k'.repeat(108)])('takes the charge key %s', async (chargeKey) => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/v1/oauth2/token')) return jsonResponse(200, { access_token: 'access-token' })
      expect(new Headers(init?.headers).get('paypal-request-id')).toBe(chargeKey)
      expect(JSON.parse(String(init?.body))).toMatchObject({ purchase_units: [{ custom_id: chargeKey, invoice_id: chargeKey }] })
      return jsonResponse(201, { id: 'ORDER1', links: [{ rel: 'approve', href: 'https://www.paypal.com/checkoutnow?token=ORDER1' }] })
    }) as unknown as typeof fetch
    await expect(createProvider(fetchMock).charge({ chargeKey, amount: 1000, currency: 'USD' })).resolves.toMatchObject({ chargeKey, providerRef: 'ORDER1' })
  })

  it('round-trips subscription create and get calls through PayPal APIs', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/v1/oauth2/token')) {
        return jsonResponse(200, { access_token: 'access-token' })
      }
      if (url.endsWith('/v1/billing/subscriptions') && init?.method === 'POST') {
        return jsonResponse(201, {
          id: 'I-SUBSCRIPTION-1',
          status: 'APPROVAL_PENDING',
          plan_id: 'plan-pro',
          custom_id: '2026-07',
        })
      }
      if (url.endsWith('/v1/billing/subscriptions/I-SUBSCRIPTION-1')) {
        return jsonResponse(200, {
          id: 'I-SUBSCRIPTION-1',
          status: 'ACTIVE',
          plan_id: 'plan-pro',
          custom_id: '2026-07',
        })
      }
      throw new Error(`unexpected fetch ${url}`)
    }) as unknown as typeof fetch
    const provider = createProvider(fetchMock)

    const created = await provider.createSubscription({
      idempotencyKey: 'idem-1',
      planId: 'plan-pro',
      currentPeriod: '2026-07',
    })
    const loaded = await provider.getSubscription(created.id)

    expect(created).toEqual({
      id: 'I-SUBSCRIPTION-1',
      status: 'APPROVAL_PENDING',
      currentPeriod: '2026-07',
      planId: 'plan-pro',
    })
    expect(loaded).toEqual({
      id: 'I-SUBSCRIPTION-1',
      status: 'ACTIVE',
      currentPeriod: '2026-07',
      planId: 'plan-pro',
    })
  })

  it('rejects invalid PayPal subscription periods and unknown statuses', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/v1/oauth2/token')) {
        return jsonResponse(200, { access_token: 'access-token' })
      }
      if (url.endsWith('/v1/billing/subscriptions/I-BAD-PERIOD')) {
        return jsonResponse(200, {
          id: 'I-BAD-PERIOD',
          status: 'ACTIVE',
          plan_id: 'plan-pro',
          custom_id: 'tenant:2026-07',
        })
      }
      if (url.endsWith('/v1/billing/subscriptions/I-BAD-STATUS')) {
        return jsonResponse(200, {
          id: 'I-BAD-STATUS',
          status: 'SOMETHING_NEW',
          plan_id: 'plan-pro',
          custom_id: '2026-07',
        })
      }
      throw new Error(`unexpected fetch ${url}`)
    }) as unknown as typeof fetch
    const provider = createProvider(fetchMock)

    await expect(provider.getSubscription('I-BAD-PERIOD')).rejects.toThrow(/period/i)
    await expect(provider.getSubscription('I-BAD-STATUS')).rejects.toThrow(/status/i)
  })
})
