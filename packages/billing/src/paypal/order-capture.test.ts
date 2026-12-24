// The one-time payment from the approved PayPal order to the money. The answers have the shape of PayPal's Orders v2 and
// Payments v2 specifications.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type ChargeRequest, isChargeFailedError } from '../index.js'
import { PaypalApiError, paypalCaptureId, paypalEventRefund, type PaypalChargeRequest, type PaypalCreds, paypalOrderId, PaypalPayloadError, PaypalProvider, paypalRefundReference } from './index.js'

const APPROVAL = 'https://www.paypal.com/checkoutnow?token=ORDER1'
const ORDER_PATH = '/v2/checkout/orders/ORDER1'
const CAPTURE_PATH = `${ORDER_PATH}/capture`
const asked = { chargeKey: 'order-1', providerRef: 'ORDER1', amount: 1250n, currency: 'USD' }
const settled = { kind: 'settled', chargeKey: 'order-1', providerRef: 'CAPTURE1', amount: 1250n, currency: 'USD' }
const pending = { kind: 'pending', chargeKey: 'order-1', providerRef: 'ORDER1' }
const backToPaypal = { kind: 'requires_client_action', chargeKey: 'order-1', providerRef: 'ORDER1', clientSecret: APPROVAL }

type Json = Record<string, unknown>
type Call = { method: string; path: string; headers: Headers; body: string }

const money = (value = '12.50', currency_code = 'USD') => ({ currency_code, value })
const captured = (status: string, over: Json = {}): Json => ({ id: 'CAPTURE1', status, amount: money(), ...over })

function order(status: string, unit: Json = {}, captures: Json[] = []): Json {
  const waiting = status === 'CREATED' || status === 'PAYER_ACTION_REQUIRED'
  return {
    id: 'ORDER1',
    intent: 'CAPTURE',
    status,
    purchase_units: [{
      reference_id: 'default', amount: money(), custom_id: 'order-1', invoice_id: 'order-1',
      ...(captures.length > 0 ? { payments: { captures } } : {}), ...unit,
    }],
    // An approved order has no approval link any more.
    links: [
      { rel: 'self', href: `https://api-m.paypal.com${ORDER_PATH}`, method: 'GET' },
      ...(waiting ? [{ rel: status === 'CREATED' ? 'approve' : 'payer-action', href: APPROVAL, method: 'GET' }] : []),
    ],
  }
}

/** The answer to a capture has the captures, but not the keys of the order. */
const answer = (...captures: Json[]) => ({ id: 'ORDER1', status: 'COMPLETED', purchase_units: [{ reference_id: 'default', payments: { captures } }] })

const refusal = (issue: string, status = 422, links: Json[] = []) => Response.json({
  name: status === 409 ? 'RESOURCE_CONFLICT' : 'UNPROCESSABLE_ENTITY',
  details: [{ issue, description: issue }],
  links: [{ rel: 'information_link', href: `https://developer.paypal.com/api/orders/v2/#error-${issue}`, method: 'GET' }, ...links],
}, { status })

/** PayPal with one order. `capture` answers the capture request and may change the order, as PayPal does. */
function paypal(first: Json, capture: (server: { order: Json; captures: number }, requestId: string) => Response | Promise<Response> = () => { throw new Error('unexpected capture') }, creds: Partial<PaypalCreds> = {}) {
  const calls: Call[] = []
  const server = { order: first, captures: 0, unreadable: false, gone: false, refund: undefined as Json | undefined }
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname, origin } = new URL(String(input))
    if (pathname === '/v1/oauth2/token') return Response.json({ access_token: 'token', expires_in: 3600 })
    if (pathname.includes('/certs/')) return new Response('-----BEGIN PUBLIC KEY-----\nAA==\n-----END PUBLIC KEY-----')
    if (pathname === '/v1/payments/sale/SALE1') return Response.json({ id: 'SALE1', state: 'completed', billing_agreement_id: 'I-SUB', create_time: '2026-12-01T00:00:00Z', amount: { total: '12.50', currency: 'USD' } })
    const method = init?.method ?? 'GET'
    calls.push({ method, path: pathname, headers: new Headers(init?.headers), body: String(init?.body ?? '') })
    if (origin !== 'https://api-m.paypal.com') throw new Error(`unexpected origin ${origin}`)
    if (method === 'GET' && pathname === ORDER_PATH) {
      if (server.unreadable) throw new TypeError('fetch failed')
      if (server.gone) return refusal('INVALID_RESOURCE_ID', 404)
      return Response.json(server.order)
    }
    if (method === 'GET' && pathname.startsWith('/v2/payments/refunds/')) return server.refund ? Response.json(server.refund) : refusal('INVALID_RESOURCE_ID', 404)
    if (method === 'POST' && pathname === CAPTURE_PATH) {
      server.captures += 1
      return capture(server, new Headers(init?.headers).get('paypal-request-id') ?? '')
    }
    if (method === 'POST' && pathname === '/v2/checkout/orders') return Response.json(server.order, { status: 201 })
    throw new Error(`unexpected ${method} ${pathname}`)
  }) as unknown as typeof fetch
  const provider = new PaypalProvider({ clientId: 'id', clientSecret: 'secret', webhookId: 'WH1', fetch: fetcher, ...creds } satisfies PaypalCreds)
  return { provider, calls, server, posts: () => calls.filter((call) => call.method === 'POST') }
}

/** Takes the money, as PayPal does for an approved order. */
const take = (server: { order: Json }, status = 'COMPLETED', over: Json = {}) => {
  server.order = order('COMPLETED', {}, [captured(status, over)])
  return Response.json(answer(captured(status, over)), { status: 201 })
}

const failure = (promise: Promise<unknown>) => promise.then((value) => { throw new Error(`expected a failure, got ${JSON.stringify(value)}`) }, (error: unknown) => error)

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('PayPal return and cancel addresses', () => {
  const request: PaypalChargeRequest = {
    chargeKey: 'order-1', amount: 1250n, currency: 'USD',
    paypal: { returnUrl: 'https://shop.example/paypal/return?order=1', cancelUrl: 'https://shop.example/cart' },
  }

  it('sends them with the order and returns the link PayPal gives for such an order', async () => {
    const { provider, calls } = paypal(order('PAYER_ACTION_REQUIRED'))
    await expect(provider.charge(request)).resolves.toEqual(backToPaypal)
    expect(JSON.parse(calls[0]!.body)).toMatchObject({
      intent: 'CAPTURE',
      payment_source: { paypal: { experience_context: {
        return_url: 'https://shop.example/paypal/return?order=1', cancel_url: 'https://shop.example/cart', user_action: 'PAY_NOW',
      } } },
    })
  })

  it('sends the same order as before without them', async () => {
    const { provider, calls } = paypal(order('CREATED'))
    const plain: ChargeRequest = { chargeKey: 'order-1', amount: 1250n, currency: 'usd' }
    await expect(provider.charge(plain)).resolves.toEqual(backToPaypal)
    expect(JSON.parse(calls[0]!.body)).toEqual({
      intent: 'CAPTURE',
      purchase_units: [{ invoice_id: 'order-1', custom_id: 'order-1', amount: { currency_code: 'USD', value: '12.50' } }],
    })
  })

  it.each([
    ['no cancel address', { returnUrl: 'https://shop.example/return' }],
    ['no return address', { cancelUrl: 'https://shop.example/cart' }],
    ['a path only', { returnUrl: '/return', cancelUrl: 'https://shop.example/cart' }],
    ['another scheme', { returnUrl: 'https://shop.example/return', cancelUrl: 'javascript:alert(1)' }],
  ])('refuses %s before calling PayPal', async (_name, addresses) => {
    const { provider, calls } = paypal(order('CREATED'))
    const error = await failure(provider.charge({ ...request, paypal: addresses } as PaypalChargeRequest))
    expect(error).toMatchObject({ code: 'INVALID_REQUEST' })
    expect(calls).toHaveLength(0)
  })
})

describe('PaypalProvider.captureOrder', () => {
  it('takes the money of an approved order', async () => {
    const { provider, posts } = paypal(order('APPROVED'), (server) => take(server))
    await expect(provider.captureOrder(asked)).resolves.toEqual(settled)
    expect(posts()).toHaveLength(1)
    const { headers, path } = posts()[0]!
    expect(path).toBe(CAPTURE_PATH)
    expect(headers.get('prefer')).toBe('return=representation')
    expect(headers.get('paypal-request-id')).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('answers from the order when it was captured before', async () => {
    const { provider, posts } = paypal(order('APPROVED'), (server) => take(server))
    await provider.captureOrder(asked)
    await expect(provider.captureOrder(asked)).resolves.toEqual(settled)
    expect(posts()).toHaveLength(1)
  })

  describe('a payment that was refunded before the app saw it', () => {
    const given = (status: string, ...values: Array<[string, string]>) => order('COMPLETED', { payments: {
      captures: [captured(status)],
      refunds: values.map(([value, refund], index) => ({ id: `REFUND${index}`, status: refund, amount: money(value) })),
    } })

    it('is not settled when all of it was refunded', async () => {
      const { provider, posts } = paypal(given('REFUNDED', ['12.50', 'COMPLETED']))
      await expect(provider.captureOrder(asked)).resolves.toEqual({ ...settled, kind: 'refunded', refunds: [{ id: 'REFUND0', status: 'COMPLETED', amount: 1250n, currency: 'USD' }] })
      expect(posts()).toHaveLength(0)
    })

    it('is refunded, whatever the order costs by now', async () => {
      const { provider } = paypal(given('REFUNDED', ['12.50', 'COMPLETED']))
      await expect(provider.captureOrder({ ...asked, amount: 9900n })).resolves.toMatchObject({ ...settled, kind: 'refunded' })
    })

    it('is settled and tells how much was refunded in part', async () => {
      const { provider } = paypal(given('PARTIALLY_REFUNDED', ['2.00', 'COMPLETED'], ['0.50', 'PENDING'], ['3.00', 'CANCELLED'], ['4.00', 'FAILED']))
      await expect(provider.captureOrder(asked)).resolves.toMatchObject({ ...settled, refundedAmount: 250n })
    })

    it('lists every refund with its status, and says which ones were made with this adapter', async () => {
      const reference = await paypalRefundReference('refund:1')
      const shown = given('PARTIALLY_REFUNDED', ['2.00', 'COMPLETED'], ['0.50', 'PENDING'])
      const [unit] = shown.purchase_units as Array<{ payments: { refunds: Json[] } }>
      Object.assign(unit!.payments.refunds[0]!, { custom_id: reference })
      const { provider } = paypal(shown)
      const refunds = [
        { id: 'REFUND0', status: 'COMPLETED', amount: 200n, currency: 'USD', reference },
        { id: 'REFUND1', status: 'PENDING', amount: 50n, currency: 'USD' },
      ]
      await expect(provider.captureOrder(asked)).resolves.toEqual({ ...settled, refundedAmount: 250n, refunds })
      await expect(provider.readCapture(asked)).resolves.toEqual({ ...settled, refundedAmount: 250n, refunds })
    })

    it('fails when PayPal does not tell how much was refunded', async () => {
      const { provider } = paypal(given('PARTIALLY_REFUNDED'))
      const error = await failure(provider.captureOrder(asked))
      expect(error).toBeInstanceOf(PaypalPayloadError)
      expect(String(error)).toContain('CAPTURE1')
    })
  })

  it('settles once when the return page and the webhook try together', async () => {
    const { provider, posts } = paypal(order('APPROVED'), (server) => server.captures === 1 ? take(server) : refusal('ORDER_ALREADY_CAPTURED'))
    const results = await Promise.all([provider.captureOrder(asked), provider.captureOrder(asked)])
    expect(results).toEqual([settled, settled])
    expect(posts()).toHaveLength(2)
  })

  it('settles when the buyer picks another way to pay after a declined one', async () => {
    const answers = new Map<string, () => Response>()
    let declined = true
    // This PayPal repeats its answer for a request ID it knows.
    const { provider, server, posts } = paypal(order('APPROVED'), (state, requestId) => {
      const answered = answers.get(requestId)
      if (answered) return answered()
      const reply = declined ? () => refusal('INSTRUMENT_DECLINED', 422, [{ rel: 'redirect', href: APPROVAL, method: 'GET' }]) : () => take(state)
      answers.set(requestId, reply)
      return reply()
    })
    await expect(provider.captureOrder(asked)).resolves.toEqual(backToPaypal)
    declined = false
    expect(server.order.status).toBe('APPROVED')
    await expect(provider.captureOrder(asked)).resolves.toEqual(settled)
    expect(posts()).toHaveLength(2)
  })

  it('stays pending while PayPal works on the other request', async () => {
    const { provider, server } = paypal(order('APPROVED'), () => refusal('PREVIOUS_REQUEST_IN_PROGRESS', 409))
    await expect(provider.captureOrder(asked)).resolves.toEqual(pending)
    take(server)
    await expect(provider.captureOrder(asked)).resolves.toEqual(settled)
  })

  it('stays pending when PayPal says captured but does not show the capture yet', async () => {
    const { provider } = paypal(order('APPROVED'), () => refusal('ORDER_ALREADY_CAPTURED'))
    await expect(provider.captureOrder(asked)).resolves.toEqual(pending)
  })

  it('stays pending when PayPal completed the order but shows no capture yet, whatever the order costs by now', async () => {
    const { provider, posts } = paypal(order('COMPLETED'))
    await expect(provider.captureOrder(asked)).resolves.toEqual(pending)
    await expect(provider.captureOrder({ ...asked, amount: 9900n })).resolves.toEqual(pending)
    expect(posts()).toHaveLength(0)
  })

  describe('without the approval of the buyer', () => {
    it.each(['CREATED', 'PAYER_ACTION_REQUIRED'])('sends the buyer to PayPal for an order that is %s', async (status) => {
      const { provider, posts } = paypal(order(status))
      await expect(provider.captureOrder(asked)).resolves.toEqual(backToPaypal)
      expect(posts()).toHaveLength(0)
    })

    it.each([
      ['ORDER_NOT_APPROVED', 'approve'],
      ['PAYER_ACTION_REQUIRED', 'payer-action'],
      ['INSTRUMENT_DECLINED', 'redirect'],
      ['REDIRECT_PAYER_FOR_ALTERNATE_FUNDING', 'redirect'],
    ])('sends the buyer back to PayPal on %s', async (issue, rel) => {
      const { provider } = paypal(order('APPROVED'), () => refusal(issue, 422, [{ rel, href: APPROVAL, method: 'GET' }]))
      await expect(provider.captureOrder(asked)).resolves.toEqual(backToPaypal)
    })

    it("fails with PayPal's answer when there is no link to send the buyer to", async () => {
      const { provider } = paypal(order('APPROVED'), () => refusal('INSTRUMENT_DECLINED'))
      const error = await failure(provider.captureOrder(asked))
      expect(error).toBeInstanceOf(PaypalApiError)
      expect(error).toMatchObject({ status: 422, body: { details: [{ issue: 'INSTRUMENT_DECLINED' }] } })
    })
  })

  describe('a payment PayPal holds or refuses', () => {
    it('stays pending until PayPal completes it', async () => {
      const { provider, server, posts } = paypal(order('APPROVED'), (state) => take(state, 'PENDING', { status_details: { reason: 'PENDING_REVIEW' } }))
      await expect(provider.captureOrder(asked)).resolves.toEqual(pending)
      await expect(provider.captureOrder(asked)).resolves.toEqual(pending)
      server.order = order('COMPLETED', {}, [captured('COMPLETED')])
      await expect(provider.captureOrder(asked)).resolves.toEqual(settled)
      expect(posts()).toHaveLength(1)
    })

    it('stays pending for a status it does not know', async () => {
      const { provider } = paypal(order('COMPLETED', {}, [captured('SOMETHING_NEW')]))
      await expect(provider.captureOrder(asked)).resolves.toEqual(pending)
    })

    it.each(['DECLINED', 'DENIED', 'FAILED'])('fails when the capture is %s', async (status) => {
      const { provider } = paypal(order('APPROVED'), (server) => take(server, status))
      for (const error of [await failure(provider.captureOrder(asked)), await failure(provider.captureOrder(asked))]) {
        expect(isChargeFailedError(error)).toBe(true)
        expect(error).toMatchObject({ code: 'CHARGE_FAILED', context: { chargeKey: 'order-1', providerRef: 'CAPTURE1', status } })
      }
    })

    it('fails when the order was cancelled', async () => {
      const { provider, posts } = paypal(order('VOIDED'))
      expect(await failure(provider.captureOrder(asked))).toMatchObject({ code: 'CHARGE_FAILED', context: { providerRef: 'ORDER1', status: 'VOIDED' } })
      expect(posts()).toHaveLength(0)
    })

    it('fails when PayPal does not have the order any more', async () => {
      const { provider, server, posts } = paypal(order('APPROVED'))
      server.gone = true
      expect(await failure(provider.captureOrder(asked))).toMatchObject({ code: 'CHARGE_FAILED', context: { providerRef: 'ORDER1', status: 'INVALID_RESOURCE_ID' } })
      expect(posts()).toHaveLength(0)
    })

    it.each([
      'COMPLIANCE_VIOLATION', 'DOMESTIC_TRANSACTION_REQUIRED', 'MAX_NUMBER_OF_PAYMENT_ATTEMPTS_EXCEEDED', 'ORDER_EXPIRED', 'PAYEE_BLOCKED_TRANSACTION',
      'PAYER_ACCOUNT_LOCKED_OR_CLOSED', 'PAYER_ACCOUNT_RESTRICTED', 'PAYER_CANNOT_PAY', 'PAYMENT_DENIED', 'TRANSACTION_BLOCKED_BY_PAYEE',
      'TRANSACTION_LIMIT_EXCEEDED', 'TRANSACTION_RECEIVING_LIMIT_EXCEEDED', 'TRANSACTION_REFUSED',
    ])('fails for good on %s', async (issue) => {
      const { provider } = paypal(order('APPROVED'), () => refusal(issue))
      expect(await failure(provider.captureOrder(asked))).toMatchObject({ code: 'CHARGE_FAILED', context: { chargeKey: 'order-1', providerRef: 'ORDER1', status: issue } })
    })

    it.each([['DUPLICATE_INVOICE_ID', 422], ['AUTH_CAPTURE_NOT_ENABLED', 422], ['SOMETHING_NEW', 422], ['PERMISSION_DENIED', 403]])("passes on PayPal's refusal %s", async (issue, status) => {
      const { provider } = paypal(order('APPROVED'), () => refusal(issue, status))
      const error = await failure(provider.captureOrder(asked))
      expect(error).toBeInstanceOf(PaypalApiError)
      expect(error).toMatchObject({ status, body: { details: [{ issue }] } })
      expect(isChargeFailedError(error)).toBe(false)
    })
  })

  describe('an answer that is lost', () => {
    const lost: Array<[string, () => Response]> = [
      ['the connection breaks', () => { throw new TypeError('fetch failed') }],
      ['PayPal answers 500', () => Response.json({ name: 'INTERNAL_SERVER_ERROR' }, { status: 500 })],
      ['the answer is cut off', () => new Response('{"id":"ORD', { status: 201, headers: { 'content-type': 'application/json' } })],
      ['the answer is empty', () => Response.json(null, { status: 201 })],
      ['the answer has no capture', () => Response.json({ id: 'ORDER1', status: 'COMPLETED' }, { status: 202 })],
    ]

    it.each(lost)('finds the payment when %s after PayPal took the money', async (_name, reply) => {
      const { provider, posts } = paypal(order('APPROVED'), (server) => { take(server); return reply() })
      await expect(provider.captureOrder(asked)).resolves.toEqual(settled)
      expect(posts()).toHaveLength(1)
    })

    it.each(lost)('stays pending when %s and the order shows no payment', async (_name, reply) => {
      const { provider } = paypal(order('APPROVED'), reply)
      await expect(provider.captureOrder(asked)).resolves.toEqual(pending)
    })

    it.each(['unreadable', 'gone'] as const)('stays pending when the order is %s afterwards', async (state) => {
      const { provider, server } = paypal(order('APPROVED'), (current) => { take(current); server[state] = true; throw new TypeError('fetch failed') })
      await expect(provider.captureOrder(asked)).resolves.toEqual(pending)
      server[state] = false
      await expect(provider.captureOrder(asked)).resolves.toEqual(settled)
    })

    it('fails when the order cannot be read at the start, and captures nothing', async () => {
      const { provider, server, posts } = paypal(order('APPROVED'), (state) => take(state))
      server.unreadable = true
      expect(await failure(provider.captureOrder(asked))).toBeInstanceOf(TypeError)
      expect(posts()).toHaveLength(0)
    })
  })

  describe('an order that is not the one asked for', () => {
    it.each([
      ['another charge', order('APPROVED', { custom_id: 'order-2', invoice_id: 'order-2' })],
      ['no charge key', order('APPROVED', { custom_id: undefined })],
      ['no amount', order('APPROVED', { amount: undefined })],
      ['another ID', { ...order('APPROVED'), id: 'ORDER2' }],
      ['two parts', { ...order('APPROVED'), purchase_units: [{ custom_id: 'order-1', amount: money() }, { custom_id: 'order-1', amount: money() }] }],
      ['a capture for another charge', order('COMPLETED', { custom_id: 'order-2' }, [captured('COMPLETED')])],
    ])('refuses %s before taking money', async (_name, other) => {
      const { provider, posts } = paypal(other, (server) => take(server))
      expect(await failure(provider.captureOrder(asked))).toBeInstanceOf(PaypalPayloadError)
      expect(posts()).toHaveLength(0)
    })

    it.each([
      ['a smaller amount', { amount: money('0.01') }],
      ['another currency', { amount: money('12.50', 'EUR') }],
    ])('cannot be paid with an order for %s, and takes no money', async (_name, unit) => {
      const { provider, posts } = paypal(order('APPROVED', unit), (server) => take(server))
      expect(await failure(provider.captureOrder(asked))).toMatchObject({ code: 'CHARGE_FAILED', context: { providerRef: 'ORDER1', status: 'AMOUNT_MISMATCH' } })
      expect(posts()).toHaveLength(0)
    })

    it('compares the payee when the app gave its merchant ID', async () => {
      const pay = (unit: Json) => paypal(order('APPROVED', unit), (server) => take(server), { merchantId: 'SELLER1' })
      await expect(pay({ payee: { merchant_id: 'SELLER1' } }).provider.captureOrder(asked)).resolves.toEqual(settled)
      for (const unit of [{ payee: { merchant_id: 'SELLER2' } }, { payee: { email_address: 'seller@example.com' } }, {}]) {
        const { provider, posts } = pay(unit)
        expect(await failure(provider.captureOrder(asked))).toBeInstanceOf(PaypalPayloadError)
        expect(posts()).toHaveLength(0)
      }
    })

    it.each(['', '../../v1/oauth2/token', 'ORDER1/capture', 'ORDER1?x=1', 'a'.repeat(37)])('refuses the order ID %j before calling PayPal', async (providerRef) => {
      const { provider, calls } = paypal(order('APPROVED'))
      expect(await failure(provider.captureOrder({ ...asked, providerRef }))).toMatchObject({ code: 'INVALID_REQUEST' })
      expect(calls).toHaveLength(0)
    })

    it.each([0n, -1250n, 1250 as unknown as bigint])('refuses the amount %s before calling PayPal', async (amount) => {
      const { provider, calls } = paypal(order('APPROVED'))
      expect(await failure(provider.captureOrder({ ...asked, amount }))).toBeInstanceOf(PaypalPayloadError)
      expect(calls).toHaveLength(0)
    })

    it.each([['12.49', 'USD'], ['12.50', 'EUR']])('does not report %s %s as settled, and names the capture', async (value, currency) => {
      const { provider } = paypal(order('APPROVED'), (server) => take(server, 'COMPLETED', { amount: money(value, currency) }))
      const error = await failure(provider.captureOrder(asked))
      expect(error).toBeInstanceOf(PaypalPayloadError)
      expect(String(error)).toContain('CAPTURE1')
      expect(isChargeFailedError(error)).toBe(false)
    })
  })

  describe('readCapture', () => {
    it.each([
      ['completed', order('COMPLETED', {}, [captured('COMPLETED')]), settled],
      ['refunded', order('COMPLETED', {}, [captured('REFUNDED')]), { ...settled, kind: 'refunded' }],
      ['held', order('COMPLETED', {}, [captured('PENDING')]), pending],
      ['not shown yet', order('COMPLETED'), pending],
      ['approved, not taken', order('APPROVED'), null],
      ['not approved', order('PAYER_ACTION_REQUIRED'), null],
    ])('tells how a payment stands that is %s, and takes nothing', async (_name, state, result) => {
      const { provider, posts } = paypal(state)
      await expect(provider.readCapture(asked)).resolves.toEqual(result)
      expect(posts()).toHaveLength(0)
    })

    it('fails for a declined capture, a cancelled order and one PayPal does not have', async () => {
      for (const state of [order('COMPLETED', {}, [captured('DECLINED')]), order('VOIDED')]) {
        expect(await failure(paypal(state).provider.readCapture(asked))).toMatchObject({ code: 'CHARGE_FAILED' })
      }
      const { provider, server } = paypal(order('APPROVED'))
      server.gone = true
      expect(await failure(provider.readCapture(asked))).toMatchObject({ code: 'CHARGE_FAILED', context: { status: 'INVALID_RESOURCE_ID' } })
    })

    it('compares key, amount and currency too', async () => {
      expect(await failure(paypal(order('COMPLETED', { custom_id: 'order-2' }, [captured('COMPLETED')])).provider.readCapture(asked))).toBeInstanceOf(PaypalPayloadError)
      expect(await failure(paypal(order('COMPLETED', {}, [captured('COMPLETED', { amount: money('0.01') })])).provider.readCapture(asked))).toBeInstanceOf(PaypalPayloadError)
    })
  })

  it('accepts the currency in small letters and returns it in capitals', async () => {
    const { provider } = paypal(order('APPROVED'), (server) => take(server))
    await expect(provider.captureOrder({ ...asked, currency: 'usd' })).resolves.toEqual(settled)
  })

  it('counts yen without decimals', async () => {
    const yen = { amount: money('1250', 'JPY') }
    const { provider } = paypal(order('APPROVED', yen), (server) => take(server, 'COMPLETED', yen))
    await expect(provider.captureOrder({ ...asked, currency: 'JPY' })).resolves.toEqual({ ...settled, currency: 'JPY' })
  })
})

const signed = {
  'paypal-auth-algo': 'SHA256withRSA', 'paypal-cert-url': 'https://api-m.paypal.com/v1/notifications/certs/CERT-1',
  'paypal-transmission-id': 't-1', 'paypal-transmission-sig': 'c2ln', 'paypal-transmission-time': new Date().toISOString(),
}

/** The signature has its own tests. */
function trustSignature() {
  const { subtle } = crypto
  vi.stubGlobal('crypto', {
    subtle: { digest: subtle.digest.bind(subtle), importKey: async () => ({}), verify: async () => true },
  })
}

const webhook = (event_type: string, resource: Json, id = 'WH-1') => JSON.stringify({ id, event_type, resource })
/** A capture event names its order apart from the capture. */
const captureEvent = (type: string, over: Json = {}, orderId = 'ORDER1') => webhook(`PAYMENT.CAPTURE.${type}`, {
  ...captured(type), custom_id: 'order-1', invoice_id: 'order-1', final_capture: true,
  supplementary_data: { related_ids: { order_id: orderId } }, ...over,
}, `WH-${type}`)

describe('PayPal order webhooks', () => {
  /** `known` is the refund that PayPal has. */
  const parse = (raw: string, known: Json | undefined = JSON.parse(raw).resource) => {
    trustSignature()
    const { provider, server } = paypal(order('APPROVED'))
    server.refund = known
    return provider.parseWebhook(raw, new Headers(signed))
  }

  it.each([
    webhook('CHECKOUT.ORDER.APPROVED', { id: 'ORDER1', purchase_units: [{ custom_id: 'order-1' }] }),
    webhook('CHECKOUT.PAYMENT-APPROVAL.REVERSED', { order_id: 'ORDER1', purchase_units: [{ custom_id: 'order-1' }] }),
    ...['COMPLETED', 'DENIED', 'DECLINED', 'PENDING'].map((type) => captureEvent(type)),
  ])('passes the event on and names the order: %s', async (raw) => {
    const event = await parse(raw)
    expect(event).toEqual({ eventId: JSON.parse(raw).id, deliveryId: 't-1', kind: 'other', raw: JSON.parse(raw) })
    expect(paypalOrderId(event)).toBe('ORDER1')
  })

  // The shape of PayPal's own example: a refund names its payment only in a link.
  const refund = { id: 'REFUND1', status: 'COMPLETED', amount: money('5.00'), links: [
    { rel: 'self', href: 'https://api-m.paypal.com/v2/payments/refunds/REFUND1' }, { rel: 'up', href: 'https://api-m.paypal.com/v2/payments/captures/CAPTURE1' },
  ] }

  it.each(['REFUNDED', 'REVERSED'])('names the payment that money went back from: %s', async (type) => {
    expect(paypalCaptureId(await parse(webhook(`PAYMENT.CAPTURE.${type}`, refund)))).toBe('CAPTURE1')
  })

  it('reads the refund from its event, and from no other one', async () => {
    const read = async (type: string, resource: Json) => paypalEventRefund(await parse(webhook(type, resource)))
    expect(await read('PAYMENT.CAPTURE.REFUNDED', refund)).toEqual({ id: 'REFUND1', status: 'COMPLETED', amount: 500n, currency: 'USD' })
    expect(await read('PAYMENT.CAPTURE.REFUNDED', { ...refund, custom_id: 'mine' })).toMatchObject({ reference: 'mine' })
    expect([await read('PAYMENT.CAPTURE.REVERSED', refund), await read('PAYMENT.CAPTURE.COMPLETED', captured('COMPLETED'))]).toEqual([null, null])
  })

  it('has the refund as PayPal has it, and the message only says which one it is', async () => {
    const raw = webhook('PAYMENT.CAPTURE.REFUNDED', {
      id: 'REFUND1', status: 'COMPLETED', amount: money('12.50'), custom_id: 'mine', links: [{ rel: 'up', href: 'https://api-m.paypal.com/v2/payments/captures/CAPTURE2' }],
    })
    const event = await parse(raw, refund)
    expect([paypalCaptureId(event), paypalEventRefund(event)]).toEqual(['CAPTURE1', { id: 'REFUND1', status: 'COMPLETED', amount: 500n, currency: 'USD' }])
    await expect(parse(raw, { ...refund, id: 'REFUND2' })).rejects.toBeInstanceOf(PaypalPayloadError)
  })

  it('is sent again when PayPal does not find the refund', async () => {
    trustSignature()
    await expect(paypal(order('APPROVED')).provider.parseWebhook(webhook('PAYMENT.CAPTURE.REFUNDED', refund), new Headers(signed))).rejects.toMatchObject({ name: 'PaypalApiError', status: 404 })
  })

  it.each([
    ['a payment', captureEvent('COMPLETED')],
    ['a refund without links', webhook('PAYMENT.CAPTURE.REFUNDED', { id: 'REFUND1' })],
    ['a refund with other links', webhook('PAYMENT.CAPTURE.REFUNDED', { id: 'REFUND1', links: [null, {}, { href: 'https://api-m.paypal.com/v2/payments/refunds/REFUND1' }] })],
  ])('names no payment for %s', async (_name, raw) => {
    expect(paypalCaptureId(await parse(raw))).toBeNull()
  })

  it.each([
    ['a refund', captureEvent('REFUNDED')],
    ['a reversal', captureEvent('REVERSED')],
    ['a capture without an order', webhook('PAYMENT.CAPTURE.COMPLETED', captured('COMPLETED'))],
    ['an order without an ID', webhook('CHECKOUT.ORDER.APPROVED', { status: 'APPROVED' })],
    ['another event', webhook('BILLING.SUBSCRIPTION.ACTIVATED', { id: 'I-SUB' })],
    ['a subscription payment', webhook('PAYMENT.SALE.COMPLETED', { id: 'SALE1', billing_agreement_id: 'I-SUB', create_time: '2026-12-01T00:00:00Z', amount: { total: '12.50', currency: 'USD' } })],
  ])('names no order for %s', async (_name, raw) => {
    expect(paypalOrderId(await parse(raw))).toBeNull()
  })

  it('does not report the refund of an order as a refund, so only the app books it', async () => {
    expect((await parse(captureEvent('REFUNDED'))).kind).toBe('other')
  })
})
