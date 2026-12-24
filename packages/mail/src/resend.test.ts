import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import { resend } from './resend.js'
import type { MailProviderError } from './index.js'

const sendMock = vi.fn<typeof fetch>()
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
beforeEach(() => { sendMock.mockReset(); vi.stubGlobal('fetch', sendMock) })
afterEach(() => { vi.unstubAllGlobals() })

it('maps MailMessage fields including replyTo to reply_to on the original provider wire', async () => {
  sendMock.mockResolvedValue(reply({ id: 're_123' }))
  await resend('test-key').send({ from: 'from@example.com', to: 'to@example.com', replyTo: 'reply@example.com',
    subject: 'Subject', html: '<p>Hi</p>', text: 'Hi', headers: { 'X-Custom': '1' } })
  expect(JSON.parse(String(sendMock.mock.calls[0]![1]?.body))).toEqual({ from: 'from@example.com', to: ['to@example.com'],
    subject: 'Subject', html: '<p>Hi</p>', text: 'Hi', headers: { 'X-Custom': '1' }, reply_to: 'reply@example.com' })
})
it('maps provider 4xx to redacted MailProviderError retaining safe provider and HTTP context', async () => {
  sendMock.mockResolvedValue(reply({ message: 'invalid from', statusCode: 422 }, 422))
  await expect(resend('test-key').send({ from: 'from@example.com', to: 'to@example.com', subject: 'Subject', text: 'Hi' }))
    .rejects.toMatchObject({ name: 'MailProviderError', provider: 'resend', message: 'resend request failed', retryable: false,
      cause: { status: 422 } } satisfies Partial<MailProviderError>)
})
it('forwards the original optional idempotencyKey as the native transport header', async () => {
  sendMock.mockResolvedValue(reply({ id: 're_idem' }))
  await resend('test-key').send({ from: 'from@example.com', to: 'to@example.com', subject: 'Subject', text: 'Hi', idempotencyKey: 'key-123' })
  expect(new Headers(sendMock.mock.calls[0]![1]?.headers).get('idempotency-key')).toBe('key-123')
  expect(JSON.parse(String(sendMock.mock.calls[0]![1]?.body))).not.toHaveProperty('idempotencyKey')
})
it('omits the idempotency header when the original key is absent', async () => {
  sendMock.mockResolvedValue(reply({ id: 're_noidem' }))
  await resend('test-key').send({ from: 'from@example.com', to: 'to@example.com', subject: 'Subject', text: 'Hi' })
  expect(new Headers(sendMock.mock.calls[0]![1]?.headers).has('idempotency-key')).toBe(false)
})
it('returns only the actual original MailResult on success', async () => {
  sendMock.mockResolvedValue(reply({ id: 're_ok', unrelated: 'data' }))
  const result = await resend('test-key').send({ from: 'from@example.com', to: 'to@example.com', subject: 'Subject', text: 'Hi' })
  expect(result).toEqual({ id: 're_ok', provider: 'resend' })
})
