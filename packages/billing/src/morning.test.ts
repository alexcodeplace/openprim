import { describe, expect, it, vi } from 'vitest'
import {
  InvalidAmountError,
  InvalidRequestError,
  isUnsupportedOperation,
  UnsupportedOperation,
  WebhookVerificationError,
} from './errors.js'
import { getProvider } from './index.js'
import { morning, type MorningChargeRequest } from './morning.js'

const encoder = new TextEncoder()

async function signature(raw: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(raw)))
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function credentials(fetchImpl: typeof fetch = fetch) {
  return {
    apiUser: 'api-user',
    apiPass: 'api-secret',
    webhookSecret: 'webhook-secret',
    baseUrl: 'https://morning.test/api/v1',
    fetch: fetchImpl,
  }
}

describe('Morning billing provider', () => {
  it('registers with the billing provider factory', () => {
    expect(getProvider('morning', credentials()).provider).toBe('morning')
  })

  it('exchanges a token and creates a hosted payment form correlated by chargeKey', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: 'bearer-token' })))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, url: 'https://pay.morning.test/form' }), {
          status: 201,
        }),
      )
    const provider = morning(credentials(fetchImpl))
    const request: MorningChargeRequest = {
      chargeKey: 'charge-42',
      amount: 1234n,
      currency: 'ils',
      morning: {
        notifyUrl: 'https://host.test/webhooks/morning',
        successUrl: 'https://host.test/paid',
        failureUrl: 'https://host.test/failed',
        pluginId: 'openprim-test',
        client: { name: 'Ada Buyer', emails: ['ada@example.test'] },
      },
    }

    await expect(provider.charge({ ...request, currency: 'jpy' })).rejects.toThrow('do not support JPY')
    expect(fetchImpl).not.toHaveBeenCalled()

    await expect(provider.charge(request)).resolves.toEqual({
      kind: 'requires_redirect',
      chargeKey: 'charge-42',
      redirectUrl: 'https://pay.morning.test/form',
    })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('https://morning.test/api/v1/account/token')
    const formCall = fetchImpl.mock.calls[1]
    expect(formCall?.[0]).toBe('https://morning.test/api/v1/payments/form')
    expect(formCall?.[1]?.headers).toMatchObject({ Authorization: 'Bearer bearer-token' })
    expect(JSON.parse(String(formCall?.[1]?.body))).toMatchObject({
      description: 'charge:charge-42',
      type: 320,
      lang: 'en',
      amount: 12.34,
      currency: 'ILS',
      vatType: 0,
      maxPayments: 1,
      pluginId: 'openprim-test',
      client: { name: 'Ada Buyer', emails: ['ada@example.test'] },
      income: [{
        description: 'charge:charge-42',
        quantity: 1,
        price: 12.34,
        currency: 'ILS',
        vatType: 0,
      }],
      successUrl: 'https://host.test/paid',
      failureUrl: 'https://host.test/failed',
      custom: 'charge-42',
      notifyUrl: 'https://host.test/webhooks/morning',
    })
  })

  it('includes Morning errorCode and errorMessage in payment-form failures', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: 'bearer-token' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: false,
        errorCode: 4400,
        errorMessage: 'income is required',
      }), { status: 400 }))
    const provider = morning(credentials(fetchImpl))

    await expect(provider.charge({
      chargeKey: 'charge-error',
      amount: 100n,
      currency: 'ILS',
      morning: {
        pluginId: 'openprim-test',
        client: { name: 'Ada Buyer', emails: ['ada@example.test'] },
        successUrl: 'https://host.test/paid',
        failureUrl: 'https://host.test/failed',
        notifyUrl: 'https://host.test/webhooks/morning',
      },
    } as MorningChargeRequest)).rejects.toThrow(
      'Morning payment form failed (HTTP 400): 4400 - income is required',
    )
  })

  it('rejects an invalid amount before making an HTTP request', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const provider = morning(credentials(fetchImpl))
    await expect(
      provider.charge({ chargeKey: 'bad', amount: 0n, currency: 'ILS' }),
    ).rejects.toBeInstanceOf(InvalidAmountError)
    expect(() => provider.checkAmount!(5000n, 'KWD')).toThrow('do not support KWD')
    expect(() => provider.checkAmount!(5000n, 'ILS')).not.toThrow()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it.each(['pluginId', 'client', 'successUrl', 'failureUrl', 'notifyUrl'] as const)(
    'rejects missing Morning %s before making an HTTP request',
    async (field) => {
      const fetchImpl = vi.fn<typeof fetch>()
      const provider = morning(credentials(fetchImpl))
      const morningExtras: Partial<NonNullable<MorningChargeRequest['morning']>> = {
        pluginId: 'openprim-test',
        client: { name: 'Ada Buyer', emails: ['ada@example.test'] },
        successUrl: 'https://host.test/paid',
        failureUrl: 'https://host.test/failed',
        notifyUrl: 'https://host.test/webhooks/morning',
      }
      delete morningExtras[field]

      await expect(provider.charge({
        chargeKey: `missing-${field}`,
        amount: 100n,
        currency: 'ILS',
        morning: morningExtras,
      } as MorningChargeRequest)).rejects.toMatchObject({
        name: 'InvalidRequestError',
        code: 'INVALID_REQUEST',
        context: { field: `morning.${field}` },
      } satisfies Partial<InvalidRequestError>)
      expect(fetchImpl).not.toHaveBeenCalled()
    },
  )

  it.each([301, 302, 303, 307, 308])('fails when Morning answers %s, and sends its credentials nowhere else', async (status) => {
    const charge: MorningChargeRequest = {
      chargeKey: 'charge-42', amount: 1234n, currency: 'ILS',
      morning: {
        notifyUrl: 'https://host.test/webhooks/morning', successUrl: 'https://host.test/paid', failureUrl: 'https://host.test/failed',
        pluginId: 'openprim-test', client: { name: 'Ada Buyer', emails: ['ada@example.test'] },
      },
    }
    const moved = () => new Response(null, { status, headers: { location: 'https://redirect-target.invalid/' } })
    const signIn = vi.fn<typeof fetch>().mockImplementation(async () => moved())
    await expect(morning(credentials(signIn)).charge(charge)).rejects.toThrow(`HTTP ${status}`)
    const form = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ token: 'bearer-token' })).mockImplementation(async () => moved())
    await expect(morning(credentials(form)).charge(charge)).rejects.toThrow(`HTTP ${status}`)
    expect([...signIn.mock.calls, ...form.mock.calls].map(([url, init]) => [String(url).split('/v1')[1], init?.redirect])).toEqual([
      ['/account/token', 'manual'], ['/account/token', 'manual'], ['/payments/form', 'manual'],
    ])
  })

  it('verifies payment/received and names the event after the payment, whatever its delivery is called', async () => {
    const provider = morning(credentials())
    const raw = JSON.stringify({
      id: 'payment-7',
      custom: { chargeKey: 'charge-7' },
      total: 1.25,
      transactions: [{ currency: 'ils' }],
    })
    const sig = await signature(raw, 'webhook-secret')
    const headers = new Headers({
      'x-webhook-signature': sig,
      'x-webhook-delivery-id': 'delivery-7',
      'x-webhook-topic': 'payment/received',
    })

    const first = await provider.parseWebhook(raw, headers)
    headers.set('x-webhook-delivery-id', 'delivery-8')
    const replay = await provider.parseWebhook(raw, headers)
    expect(first).toEqual({
      eventId: 'payment:payment-7',
      kind: 'settlement',
      chargeKey: 'charge-7',
      providerRef: 'payment-7',
      amount: 125n,
      currency: 'ILS',
    })
    expect(replay.eventId).toBe(first.eventId)
  })

  it('rejects a bad webhook signature', async () => {
    const provider = morning(credentials())
    await expect(
      provider.parseWebhook('{}', new Headers({
        'x-webhook-signature': '0'.repeat(64),
        'x-webhook-delivery-id': 'delivery-bad',
        'x-webhook-topic': 'payment/received',
      })),
    ).rejects.toBeInstanceOf(WebhookVerificationError)
  })

  it('maps non-payment topics to other after authentication, and counts the same body once', async () => {
    const provider = morning(credentials())
    const raw = JSON.stringify({ id: 'document-1' })
    const read = async (body: string, delivery: string) => provider.parseWebhook(body, new Headers({
      'x-webhook-signature': await signature(body, 'webhook-secret'),
      'x-webhook-delivery-id': delivery,
      'x-webhook-topic': 'document/created',
    }))
    const event = await read(raw, 'delivery-1')
    expect(event).toEqual({ eventId: expect.stringMatching(/^body:[0-9a-f]{64}$/), kind: 'other', raw: { id: 'document-1' } })
    expect((await read(raw, 'payment:payment-7')).eventId).toBe(event.eventId)
    expect((await read(JSON.stringify({ id: 'document-2' }), 'delivery-1')).eventId).not.toBe(event.eventId)
  })

  it.each([
    ['an invoice with its receipt', { type: 320, number: 60873, businessId: 'business-1' }],
    ['a credit note', { type: 330 }],
    ['an expense', { documentType: 305 }],
  ])('takes the message about %s for no payment, whatever its topic is', async (_name, fields) => {
    const raw = JSON.stringify({ id: 'document-1', custom: 'charge-7', total: 1.25, currency: 'ILS', transactions: [{ price: 1.25, currency: 'ILS' }], ...fields })
    const event = await morning(credentials()).parseWebhook(raw, new Headers({
      'x-webhook-signature': await signature(raw, 'webhook-secret'),
      'x-webhook-delivery-id': 'delivery-7',
      'x-webhook-topic': 'payment/received',
    }))
    expect(event).toMatchObject({ kind: 'other', raw: { id: 'document-1' } })
  })

  it.each(['payment/refunded', 'payment/canceled', 'document/created'])('reports no refund for the topic %s, so only the app can book one', async (topic) => {
    const raw = JSON.stringify({ id: 'payment-7', custom: { chargeKey: 'charge-7' }, total: 1.25, transactions: [{ currency: 'ils' }] })
    const event = await morning(credentials()).parseWebhook(raw, new Headers({
      'x-webhook-signature': await signature(raw, 'webhook-secret'),
      'x-webhook-delivery-id': 'delivery-7',
      'x-webhook-topic': topic,
    }))
    expect(event.kind).toBe('other')
  })

  it('reports refunds as a typed unsupported operation', async () => {
    const provider = morning(credentials())
    const refund = provider.refund({
      refundKey: 'refund-1',
      refundId: 'refund-1',
      chargeKey: 'charge-1',
      amount: 100n, currency: 'USD',
    })
    await expect(refund).rejects.toMatchObject({
      name: 'UnsupportedOperation',
      code: 'UNSUPPORTED_OPERATION',
      operation: 'refund',
      provider: 'morning',
    } satisfies Partial<UnsupportedOperation>)
    await expect(refund.catch((error: unknown) => isUnsupportedOperation(error))).resolves.toBe(true)
  })
})
