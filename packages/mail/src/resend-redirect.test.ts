// Resend sends go out through @openprim/util/outbound-fetch with redirect 'manual' (Workers refuse 'error'): a redirect
// answer is a non-retryable MailProviderError and its Location is never requested with the API key.
import { OutboundFetchError } from '@openprim/util/outbound-fetch'
import { describe, expect, it, vi } from 'vitest'
import { makeResendAdapter } from './resend.js'

const message = { from: 'from@example.com', to: 'to@example.com', subject: 'Subject', text: 'Body' }

describe('Resend redirect answers', () => {
  it.each([301, 302, 303, 307, 308])('a %s answer is refused without a retry or a second request', async status => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response('moved', { status, headers: { location: 'https://redirect-target.invalid/' } }))
    await expect(makeResendAdapter({ apiKey: 'offline-adapter-fixture', fetchImpl: fetcher }).send(message))
      .rejects.toMatchObject({ name: 'MailProviderError', provider: 'resend', retryable: false, cause: { status } })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ redirect: 'manual', credentials: 'omit', cache: 'no-store' })
  })

  it('a request that can not be sent is not retryable', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => { throw new OutboundFetchError('invalid_request') })
    await expect(makeResendAdapter({ apiKey: 'offline-adapter-fixture', fetchImpl: fetcher }).send(message))
      .rejects.toMatchObject({ name: 'MailProviderError', message: 'resend request failed', retryable: false })
  })

  it('a transport failure stays a retryable "unavailable"', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => { throw new TypeError('socket fixture') })
    await expect(makeResendAdapter({ apiKey: 'offline-adapter-fixture', fetchImpl: fetcher }).send(message))
      .rejects.toMatchObject({ name: 'MailProviderError', message: 'resend request unavailable', retryable: true })
  })
})
