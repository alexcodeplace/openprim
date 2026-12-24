import { describe, expect, it, vi } from 'vitest'
import { MailProviderError } from './index.js'
import { sendgrid } from './sendgrid.js'

describe('sendgrid', () => {
  it('maps the mail envelope and returns SendGrid x-message-id without inventing an idempotency header', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(null, {
        status: 202,
        headers: { 'x-message-id': 'sg-message-123' },
      }),
    )
    const adapter = sendgrid('sg-secret', { fetch: fetchImpl })

    await expect(
      adapter.send({
        from: 'Example Store <members@example.com>',
        to: ['Member <member@example.com>', 'second@example.com'],
        replyTo: 'support@example.com',
        cc: 'copy@example.com',
        subject: 'Welcome',
        text: 'Hello',
        html: '<p>Hello</p>',
        headers: { 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
        tags: { kind: 'digest' },
        idempotencyKey: 'job-dedup-owned-upstream',
      }),
    ).resolves.toEqual({ id: 'sg-message-123', provider: 'sendgrid' })

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0]!
    expect(url).toBe('https://api.sendgrid.com/v3/mail/send')
    expect(init?.headers).toEqual({
      authorization: 'Bearer sg-secret',
      'content-type': 'application/json',
    })
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    expect(body).toMatchObject({
      from: { email: 'members@example.com', name: 'Example Store' },
      reply_to: { email: 'support@example.com' },
      subject: 'Welcome',
      categories: ['kind:digest'],
      content: [
        { type: 'text/plain', value: 'Hello' },
        { type: 'text/html', value: '<p>Hello</p>' },
      ],
    })
    expect(body.personalizations).toEqual([
      {
        to: [
          { email: 'member@example.com', name: 'Member' },
          { email: 'second@example.com' },
        ],
        cc: [{ email: 'copy@example.com' }],
        headers: { 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
      },
    ])
  })

  it('marks 429 and 5xx responses retryable, but ordinary 4xx terminal', async () => {
    for (const [status, retryable] of [
      [429, true],
      [503, true],
      [400, false],
    ] as const) {
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify({ errors: [{ message: 'provider says no' }] }), { status }),
      )
      const adapter = sendgrid('sg-secret', { fetch: fetchImpl })

      const error = await adapter
        .send({
          from: 'members@example.com',
          to: 'member@example.com',
          subject: 'Test',
          text: 'test',
        })
        .catch((caught: unknown) => caught)

      expect(error).toBeInstanceOf(MailProviderError)
      expect((error as MailProviderError).provider).toBe('sendgrid')
      expect((error as MailProviderError).retryable).toBe(retryable)
    }
  })

  it('fails closed when a successful response omits x-message-id and treats network failures as retryable', async () => {
    const missingId = sendgrid('sg-secret', {
      fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 202 })),
    })
    await expect(
      missingId.send({
        from: 'members@example.com',
        to: 'member@example.com',
        subject: 'Test',
        text: 'test',
      }),
    ).rejects.toMatchObject({ name: 'MailProviderError', provider: 'sendgrid', retryable: false })

    const networkFailure = sendgrid('sg-secret', {
      fetch: vi.fn<typeof fetch>().mockRejectedValue(new Error('socket gone')),
    })
    await expect(
      networkFailure.send({
        from: 'members@example.com',
        to: 'member@example.com',
        subject: 'Test',
        text: 'test',
      }),
    ).rejects.toMatchObject({ name: 'MailProviderError', provider: 'sendgrid', retryable: true })
  })
})
