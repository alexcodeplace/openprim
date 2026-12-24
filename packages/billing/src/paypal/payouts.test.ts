import { describe, expect, it, vi } from 'vitest'
import { paypal } from './index.js'
import { payoutRequestKey, type PayoutRequest } from '../payouts.js'

const request: PayoutRequest = { payoutId: '6a293db4-c26e-444a-a421-c77817b1a2dd', amountMinor: 5031n, currency: 'USD', recipient: { kind: 'email', id: 'member@example.test' } }
const key = 'payout:6a293db4-c26e-444a-a421-c77817b1a2dd'
const ref = 'ABCDEF1234567'
function batch(status: string) {
  return { total_items: 1, total_pages: 1, batch_header: { payout_batch_id: ref, batch_status: 'SUCCESS', sender_batch_header: { sender_batch_id: key } },
    items: [{ payout_batch_id: ref, transaction_status: status, payout_item: { recipient_type: 'EMAIL', receiver: request.recipient.id, sender_item_id: key, amount: { currency: 'USD', value: '50.31' } } }] }
}
function provider(responses: Array<unknown | Response | Error>) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); calls.push({ url, init })
    if (url.endsWith('/v1/oauth2/token')) return Response.json({ access_token: 'fixture-token', expires_in: 3600 })
    const response = responses.shift()
    if (response instanceof Error) throw response
    return response instanceof Response ? response : Response.json(response, { status: init?.method === 'POST' ? 201 : 200 })
  }) as typeof fetch
  return { client: paypal({ clientId: 'fixture', clientSecret: 'fixture', webhookId: 'fixture', apiBaseUrl: 'https://api-m.sandbox.paypal.com', fetch: fetcher }), calls }
}

describe('secaudit-reviewed-payout PayPal adapter', () => {
  it('reuses OAuth and sends one frozen item with exact amount and canonical keys', async () => {
    const { client, calls } = provider([{ batch_header: { payout_batch_id: ref, batch_status: 'PENDING', sender_batch_header: { sender_batch_id: key } } }, batch('UNCLAIMED')])
    expect(await client.submitPayout(request)).toEqual({ status: 'submitted', providerRef: ref })
    expect(await client.readPayout(request, ref)).toEqual({ status: 'pending', providerRef: ref, code: 'UNCLAIMED' })
    expect(calls.filter(call => call.url.endsWith('/v1/oauth2/token'))).toHaveLength(1)
    const sent = calls.find(call => call.url.endsWith('/v1/payments/payouts'))!
    expect(new Headers(sent.init?.headers).get('PayPal-Request-Id')).toBe(payoutRequestKey(request.payoutId))
    expect(JSON.parse(String(sent.init?.body))).toEqual({ sender_batch_header: { sender_batch_id: key }, items: [{ recipient_type: 'EMAIL', receiver: request.recipient.id, sender_item_id: key, amount: { value: '50.31', currency: 'USD' } }] })
    expect(sent.init?.redirect).toBe('manual')
    expect(sent.init?.signal).toBeInstanceOf(AbortSignal)
  })
  it('never calls a batch SUCCESS response paid without verified item success', async () => {
    const { client } = provider([{ batch_header: batch('SUCCESS').batch_header }, batch('SUCCESS')])
    expect((await client.submitPayout(request)).status).toBe('submitted')
    expect(await client.readPayout(request, ref)).toEqual({ status: 'paid', providerRef: ref })
  })
  it.each(['PENDING', 'UNCLAIMED', 'ONHOLD', 'BLOCKED'])('preserves the reservation for %s', async status => {
    const { client } = provider([batch(status)])
    expect((await client.readPayout(request, ref)).status).toBe('pending')
  })
  it.each(['FAILED', 'RETURNED', 'REFUNDED'])('reports definitive %s separately from uncertain outcomes', async status => {
    const { client } = provider([batch(status)])
    expect(await client.readPayout(request, ref)).toEqual({ status: 'failed', providerRef: ref, code: status })
  })
  it('makes zero payment calls for invalid recipient or unsupported precision', async () => {
    const { client, calls } = provider([])
    await expect(client.submitPayout({ ...request, currency: 'JPY' })).rejects.toMatchObject({ code: 'PAYOUT_UNSUPPORTED_CURRENCY' })
    await expect(client.submitPayout({ ...request, recipient: { kind: 'email', id: 'bad' } })).rejects.toMatchObject({ code: 'PAYOUT_INVALID_INPUT' })
    expect(calls).toEqual([])
  })
  it('says before the submission whether PayPal can make a payout', () => {
    const { client, calls } = provider([])
    expect(() => client.checkPayout(request)).not.toThrow()
    expect(() => client.checkPayout({ ...request, currency: 'JPY' })).toThrow('PAYOUT_UNSUPPORTED_CURRENCY')
    expect(() => client.checkPayout({ ...request, recipient: { kind: 'account', id: 'abc' } })).toThrow('PAYOUT_UNSUPPORTED_RECIPIENT')
    expect(calls).toEqual([])
  })
  it('reports a request PayPal found invalid as failed, because no payout was made', async () => {
    const { client } = provider([Response.json({ name: 'VALIDATION_ERROR' }, { status: 400 })])
    expect(await client.submitPayout(request)).toEqual({ status: 'failed', code: 'PAYPAL_PAYOUT_REJECTED' })
  })
  it('never retries a POST after a timeout, 5xx, duplicate or malformed acceptance', async () => {
    for (const response of [new Error('private detail'), new Response('down', { status: 503 }), Response.json({ name: 'DUPLICATE_BATCH_ID' }, { status: 400 }), {}]) {
      const { client, calls } = provider([response])
      expect((await client.submitPayout(request)).status).toBe('unknown')
      expect(calls.filter(call => call.url.endsWith('/v1/payments/payouts'))).toHaveLength(1)
    }
  })
  it('recognizes an explicit provider rejection without exposing raw details', async () => {
    const { client } = provider([Response.json({ name: 'SENDER_EMAIL_UNCONFIRMED', message: 'private detail' }, { status: 403 })])
    expect(await client.submitPayout(request)).toEqual({ status: 'failed', code: 'PAYPAL_PAYOUT_REJECTED' })
  })
  it('rejects tuple mismatches and non-single-item batches without resubmission', async () => {
    for (const mutate of [
      (value: ReturnType<typeof batch>) => { value.items[0]!.payout_item.receiver = 'attacker@example.test' },
      (value: ReturnType<typeof batch>) => { value.items[0]!.payout_item.amount.value = '50.32' },
      (value: ReturnType<typeof batch>) => { value.items[0]!.payout_item.amount.currency = 'EUR' },
      (value: ReturnType<typeof batch>) => { value.items[0]!.payout_item.sender_item_id = 'another' },
      (value: ReturnType<typeof batch>) => { value.batch_header.sender_batch_header.sender_batch_id = 'another' },
      (value: ReturnType<typeof batch>) => { value.items.push(value.items[0]!) },
    ]) {
      const value = batch('SUCCESS'); mutate(value)
      const { client, calls } = provider([value])
      expect((await client.readPayout(request, ref)).status).toBe('unknown')
      expect(calls.filter(call => call.url.includes('/payments/') && call.init?.method === 'POST')).toEqual([])
    }
  })
  it('rejects path injection and never follows returned provider links', async () => {
    const { client, calls } = provider([{ ...batch('SUCCESS'), links: [{ rel: 'self', href: 'https://attacker.example/steal' }] }])
    await expect(client.readPayout(request, '../tokens')).rejects.toMatchObject({ code: 'PAYOUT_INVALID_INPUT' })
    expect(calls).toEqual([])
    expect((await client.readPayout(request, ref)).status).toBe('paid')
    expect(calls.every(call => call.url.startsWith('https://api-m.sandbox.paypal.com/'))).toBe(true)
  })
})
