// Messages about the payments of a subscription, signed as PayPal signs them, and a PayPal that answers the lookups.
import { crc32 } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { ingestWebhook, type DedupStore, type ProviderEvent } from '../index.js'
import { PaypalProvider } from './index.js'

type Json = Record<string, unknown>

const SUBSCRIPTION = 'I-BW452GLLEP1G'
const { privateKey, publicKey } = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])
const base64 = (bytes: ArrayBuffer) => Buffer.from(bytes).toString('base64')
const certificate = `-----BEGIN PUBLIC KEY-----\n${base64(await crypto.subtle.exportKey('spki', publicKey))}\n-----END PUBLIC KEY-----`

let deliveries = 0
async function sign(body: string, over: { id?: string; time?: string; certificate?: string } = {}): Promise<Headers> {
  const { id = `delivery-${++deliveries}`, time = new Date().toISOString() } = over
  const signed = new TextEncoder().encode(`${id}|${time}|WH1|${crc32(body)}`)
  return new Headers({
    'paypal-auth-algo': 'SHA256withRSA',
    'paypal-cert-url': over.certificate ?? 'https://api.paypal.com/v1/notifications/certs/CERT-1',
    'paypal-transmission-id': id,
    'paypal-transmission-time': time,
    'paypal-transmission-sig': base64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, signed)),
  })
}

const sale = (over: Json = {}): Json => ({
  id: 'SALE1', state: 'completed', amount: { total: '12.00', currency: 'USD' }, billing_agreement_id: SUBSCRIPTION,
  create_time: '2026-07-04T10:00:00Z', ...over,
})
const refund = (over: Json = {}): Json => ({
  id: 'REFUND1', state: 'completed', amount: { total: '3.25', currency: 'USD' }, sale_id: 'SALE1', create_time: '2026-08-02T10:00:00Z', ...over,
})
const paid = (resource: Json = sale(), id = 'WH-PAID') => JSON.stringify({ id, event_type: 'PAYMENT.SALE.COMPLETED', resource })
/** PayPal's message about a refund names the payment, but not its subscription. */
const refunded = (resource: Json = refund(), id = 'WH-REFUNDED') => JSON.stringify({ id, event_type: 'PAYMENT.SALE.REFUNDED', resource })

/** What PayPal's API has. A function answers in its own way. */
function paypal(resources: { sales?: Json[]; refunds?: Json[]; answer?: () => Response } = {}) {
  const { sales = [sale()], refunds = [refund()] } = resources
  const reads: string[] = []
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input))
    if (pathname === '/v1/oauth2/token') return Response.json({ access_token: 'token', expires_in: 3600 })
    if (pathname.includes('/certs/')) return new Response(certificate)
    reads.push(pathname)
    if (resources.answer) return resources.answer()
    const [, , , kind, id] = pathname.split('/')
    const found = (kind === 'sale' ? sales : kind === 'refund' ? refunds : []).find((each) => each.id === id)
    return found ? Response.json(found) : Response.json({ name: 'INVALID_RESOURCE_ID' }, { status: 404 })
  })
  const provider = new PaypalProvider({ clientId: 'id', clientSecret: 'secret', webhookId: 'WH1', fetch: fetcher as typeof fetch })
  const parse = async (body: string) => provider.parseWebhook(body, await sign(body))
  return { provider, parse, reads, resources }
}

/** Remembers IDs as the SQL in the documentation of `DedupStore` does. */
function memoryStore(): DedupStore {
  const claims = new Map<string, { token: string | null; processed: boolean }>()
  return {
    async claim(id, token) {
      const row = claims.get(id)
      if (row?.processed) return 'processed'
      if (row?.token) return 'in_flight'
      claims.set(id, { token, processed: false })
      return 'won'
    },
    async markProcessed(id) { claims.set(id, { token: null, processed: true }) },
    async releaseClaim(id, token) { if (claims.get(id)?.token === token) claims.delete(id) },
  }
}

/** An app that takes webhooks. `booked` has the calls to the ledger, `seen` what `dispatch` got. */
function app(provider: PaypalProvider) {
  const booked: Array<{ key: string; delta: bigint }> = []
  const seen: ProviderEvent[] = []
  const deps = {
    provider, db: {} as never, dedupStore: memoryStore(),
    ledger: { appendEntry: async (_db: unknown, { key, delta }: { key: string; delta: bigint }) => { booked.push({ key, delta }); return { inserted: true, id: key } } },
    dispatch: async (event: ProviderEvent) => { seen.push(event) },
  }
  const deliver = async (body: string, headers?: Headers) =>
    (await ingestWebhook(new Request('https://shop.example/paypal', { method: 'POST', headers: headers ?? await sign(body), body }), deps)).status
  return { deliver, booked, seen, deps }
}

describe('a payment of a subscription', () => {
  it('is reported as PayPal has it, and the message only says which one it is', async () => {
    const { parse, reads } = paypal()
    const event = await parse(paid({ id: 'SALE1', state: 'completed', amount: { total: '99.00', currency: 'EUR' } }))
    expect(event).toMatchObject({
      eventId: 'WH-PAID', kind: 'settlement', providerRef: 'SALE1', amount: 1200, amountMinor: 1200n, currency: 'USD',
      subscriptionId: SUBSCRIPTION, period: '2026-07',
    })
    expect(reads).toEqual(['/v1/payments/sale/SALE1'])
  })

  it.each(['partially_refunded', 'refunded'])('is still reported in full when it is %s by now', async (state) => {
    await expect(paypal({ sales: [sale({ state })] }).parse(paid())).resolves.toMatchObject({ kind: 'settlement', amount: 1200 })
  })

  it.each([
    ['PayPal has no such payment', { sales: [] }],
    ['PayPal has not completed it', { sales: [sale({ state: 'pending' })] }],
    ['PayPal has it for another subscription', { sales: [sale({ billing_agreement_id: 'I-OTHER1234567' })] }],
    ['PayPal has no amount', { sales: [sale({ amount: undefined })] }],
    ['PayPal has an amount of zero', { sales: [sale({ amount: { total: '0.00', currency: 'USD' } })] }],
    ['PayPal is down', { answer: () => new Response('', { status: 503 }) }],
    ['PayPal answers with another payment', { answer: () => Response.json(sale({ id: 'SALE2' })) }],
  ])('is not settled when %s, and PayPal sends the message again', async (_name, resources) => {
    const { provider } = paypal(resources)
    const { deliver, booked, seen } = app(provider)
    expect(await deliver(paid())).toBe(500)
    expect([booked, seen]).toEqual([[], []])
  })

  it('is settled by a later message when PayPal could not be reached at first', async () => {
    const { provider, resources } = paypal({ answer: () => { throw new TypeError('fetch failed') } })
    const { deliver, booked, seen } = app(provider)
    expect(await deliver(paid())).toBe(500)
    delete resources.answer
    expect(await deliver(paid())).toBe(200)
    expect([booked.length, seen.length]).toEqual([1, 1])
  })

  it('that PayPal refused is passed on, and nothing is booked', async () => {
    const { deliver, booked, seen } = app(paypal({ sales: [sale({ state: 'denied' })] }).provider)
    expect(await deliver(paid())).toBe(200)
    expect(booked).toEqual([])
    expect(seen).toMatchObject([{ kind: 'other' }])
  })

  it.each(['../../v2/payments/captures/CAPTURE1', 'SALE1?x=1', 'SALE1/refund', 'x'.repeat(129)])('is not looked up under the ID %s', async (id) => {
    const { provider, reads } = paypal()
    expect(await app(provider).deliver(paid(sale({ id })))).toBe(500)
    expect(reads).toEqual([])
  })
})

describe('a refund of a subscription payment', () => {
  const expected = { eventId: 'WH-REFUNDED', kind: 'refund', providerChargeId: 'SALE1', providerRef: 'REFUND1', amount: 325, currency: 'USD', subscriptionId: SUBSCRIPTION }

  it.each([
    ['names only the payment', refund()],
    ['names the subscription and no period', refund({ billing_agreement_id: SUBSCRIPTION })],
    ['has another amount', refund({ amount: { total: '12.00', currency: 'EUR' } })],
    ['has the amount with a minus', refund({ amount: { total: '-3.25', currency: 'USD' } })],
  ])('is reported as PayPal has it when the message %s', async (_name, resource) => {
    const { parse, reads } = paypal()
    expect(await parse(refunded(resource))).toMatchObject(expected)
    expect(reads).toEqual(['/v1/payments/refund/REFUND1', '/v1/payments/sale/SALE1'])
  })

  it('may have a minus in the answer of PayPal, too', async () => {
    await expect(paypal({ refunds: [refund({ amount: { total: '-3.25', currency: 'USD' } })] }).parse(refunded())).resolves.toMatchObject(expected)
  })

  it.each([
    ['has no such refund', { refunds: [] }],
    ['has not completed it', { refunds: [refund({ state: 'pending' })] }],
    ['has it for a payment it does not have', { sales: [] }],
  ])('is not reported while PayPal %s, and PayPal sends the message again', async (_name, resources) => {
    const { deliver, seen } = app(paypal(resources).provider)
    expect(await deliver(refunded())).toBe(500)
    expect(seen).toEqual([])
  })

  it.each(['failed', 'cancelled'])('that is %s is passed on as another event', async (state) => {
    await expect(paypal({ refunds: [refund({ state })] }).parse(refunded())).resolves.toMatchObject({ kind: 'other' })
  })
})
