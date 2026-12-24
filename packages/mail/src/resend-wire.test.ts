import { afterEach, expect, it, vi } from 'vitest'
import { Resend } from 'resend'
import { resend } from './resend.js'

afterEach(() => { vi.unstubAllGlobals() })
it('preserves the original successful SDK wire for every supported message field', async () => {
  const requests: RequestInit[] = []
  const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
    requests.push(init!)
    return new Response(JSON.stringify({ id: 'original-message' }), { headers: { 'content-type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetcher)
  const key = 'offline-wire-fixture', deliveryKey = 'native-key-1'
  const message = { from: 'Operator <from@example.com>', to: 'to@example.com', cc: ['copy@example.com'], bcc: 'hidden@example.com',
    replyTo: 'reply@example.com', subject: 'Same subject', text: 'Same text', html: '<p>Same text</p>', headers: { 'X-Original': 'value' },
    tags: { purpose: 'original' }, idempotencyKey: deliveryKey }
  await new Resend(key, { baseUrl: 'https://api.resend.com' }).emails.send({ from: message.from, to: [message.to], cc: message.cc,
    bcc: [message.bcc], replyTo: message.replyTo, subject: message.subject, text: message.text, html: message.html, headers: message.headers,
    tags: [{ name: 'purpose', value: 'original' }] }, { idempotencyKey: deliveryKey })
  expect(await resend(key, { fetch: fetcher }).send(message)).toEqual({ id: 'original-message', provider: 'resend' })
  expect(requests).toHaveLength(2)
  expect(JSON.parse(String(requests[0]!.body))).toEqual(JSON.parse(String(requests[1]!.body)))
  for (const name of ['authorization', 'content-type', 'idempotency-key']) {
    expect(new Headers(requests[0]!.headers).get(name)).toBe(new Headers(requests[1]!.headers).get(name))
  }
})
