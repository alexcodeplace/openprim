import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import { createMail, MailProviderError, type MailAdapter, type MailMessage, type MailResult } from '@openprim/mail'
import { emailChannel, type EmailMessage, type MailSend } from './email.js'
import { HtmlTemplateContextError, notify, type RenderedMessage } from './index.js'

describe('emailChannel', () => {
  it('takes the mail of @openprim/mail as it is', () => {
    expectTypeOf<EmailMessage>().toEqualTypeOf<MailMessage>()
    expectTypeOf<MailAdapter>().toExtend<{ send: MailSend }>()
    // `duplicate` is optional, so an adapter fits also when mail calls it something else.
    expectTypeOf<Awaited<ReturnType<MailSend>>>().toEqualTypeOf<Pick<MailResult, 'id' | 'duplicate'>>()
  })

  it('calls fake mail.send with the mapped MailMessage', async () => {
    /** @type {import('@openprim/mail').MailMessage | undefined} */
    let captured
    const mail = {
      send: vi.fn(async (msg) => {
        captured = structuredClone(msg)
        return { id: 'mail-1', provider: 'fake' }
      }),
    }

    const channel = emailChannel(mail)
    const rendered: RenderedMessage = {
      subject: 'Hello Dana',
      body: 'Your order shipped',
      html: '<p>Your order shipped</p>',
    }
    const result = await channel.send(rendered, {
      to: 'user@example.com',
      from: 'noreply@example.com',
      idempotencyKey: 'evt-1:email',
    })

    expect(result).toEqual({ ok: true, id: 'mail-1' })
    expect(captured).toEqual({
      from: 'noreply@example.com',
      to: 'user@example.com',
      subject: 'Hello Dana',
      text: 'Your order shipped',
      html: '<p>Your order shipped</p>',
      idempotencyKey: 'evt-1:email',
    })
  })

  it('notify escapes data in the HTML part and leaves the text part as is', async () => {
    let captured: import('@openprim/mail').MailMessage | undefined
    const mail = {
      send: vi.fn(async (msg: import('@openprim/mail').MailMessage) => {
        captured = structuredClone(msg)
        return { id: 'mail-1', provider: 'fake' }
      }),
    }
    const name = '<a href="https://evil.example/">Dana</a>'

    const results = await notify(
      {
        type: 'lead.created',
        userId: 'agent-1',
        template: { subject: 'New lead: {{name}}', body: 'Lead: {{name}}', html: '<p>Lead: {{name}}</p>' },
        data: { name },
        recipients: { email: { to: 'agent@example.com', from: 'noreply@example.com' } },
      },
      {
        adapters: [emailChannel(mail)],
        preferences: { getEnabledChannels: async () => ['email'] },
        dedup: { seen: async () => false, mark: async () => {} },
      },
    )

    expect(results).toEqual([{ channel: 'email', status: 'sent', id: 'mail-1' }])
    expect(captured?.html).toBe('<p>Lead: &lt;a href=&quot;https://evil.example/&quot;&gt;Dana&lt;/a&gt;</p>')
    expect(captured?.text).toBe(`Lead: ${name}`)
    expect(captured?.subject).toBe(`New lead: ${name}`)
  })

  it('rejects invalid HTML slots before delivery or dedup writes', async () => {
    const send = vi.fn(async () => ({ id: 'mail-1', provider: 'fake' }))
    const mark = vi.fn(async () => {})
    await expect(notify(
      {
        id: 'lead-1',
        type: 'lead.created',
        userId: 'recipient-1',
        template: { body: 'New lead', html: '<a href="{{url}}">View lead</a>' },
        data: { url: 'https://example.com/lead' },
        recipients: { email: { to: 'recipient@example.com', from: 'noreply@example.com' } },
      },
      {
        adapters: [emailChannel({ send })],
        preferences: { getEnabledChannels: async () => ['email'] },
        dedup: { seen: async () => false, mark },
      },
    )).rejects.toThrow(HtmlTemplateContextError)
    expect(send).not.toHaveBeenCalled()
    expect(mark).not.toHaveBeenCalled()
  })

  it.each([
    ['a line break in the subject', { subject: 'Hello\nBcc: other@example.com' }, {}],
    ['a second address in the name', {}, { to: 'other@example.com, Dana <user@example.com>' }],
    ['no address', {}, { to: 'Dana' }],
  ])('a message that can never be sent is not retried: %s', async (_, rendered, recipient) => {
    const send = vi.fn(async () => ({ id: 'mail-1', provider: 'fake' }))
    const result = await emailChannel(createMail({ send })).send(
      { body: 'hi', ...rendered },
      { to: 'user@example.com', from: 'noreply@example.com', ...recipient },
    )
    expect(result).toMatchObject({ ok: false, error: { retryable: false, code: 'MailValidationError' } })
    expect(send).not.toHaveBeenCalled()
  })

  it('a refusal from another copy of @openprim/mail is not retried either', async () => {
    // Two versions in one app: the same names, but not the same classes.
    class MailProviderError extends Error { override name = 'MailProviderError'; constructor(readonly retryable: boolean) { super('refused') } }
    class MailValidationError extends Error { override name = 'MailValidationError' }
    for (const [error, retryable] of [[new MailProviderError(false), false], [new MailProviderError(true), true], [new MailValidationError('invalid'), false]] as const) {
      const result = await emailChannel({ send: async () => { throw error } }).send({ body: 'hi' }, { to: 'user@example.com', from: 'noreply@example.com' })
      expect(result).toEqual({ ok: false, error: { message: error.message, retryable, code: error.name } })
    }
  })

  it('an email that the provider has had before is neither sent nor failed', async () => {
    const send = vi.fn(async () => ({ id: 'key-1', provider: 'brevo', duplicate: true as const }))
    const mark = vi.fn(async () => {})
    const results = await notify(
      {
        id: 'lead-1', type: 'lead.created', userId: 'recipient-1', template: { subject: 'New lead', body: 'New lead' }, data: {},
        recipients: { email: { to: 'recipient@example.com', from: 'noreply@example.com', idempotencyKey: 'lead-1' } },
      },
      { adapters: [emailChannel({ send })], preferences: { getEnabledChannels: async () => ['email'] }, dedup: { seen: async () => false, mark } },
    )
    expect(results).toEqual([{ channel: 'email', status: 'deduped', id: 'key-1' }])
    expect(mark).toHaveBeenCalledTimes(1)
  })

  it('an error that says nothing about itself can be retried', async () => {
    const send = async () => { throw new Error('socket closed') }
    expect(await emailChannel({ send }).send({ body: 'hi' }, { to: 'user@example.com', from: 'noreply@example.com' }))
      .toEqual({ ok: false, error: { message: 'socket closed', retryable: true } })
  })

  it('surfaces mail failure as channel Result (retryable)', async () => {
    const mail = {
      send: vi.fn(async () => {
        throw new MailProviderError('provider 503', 'fake', true)
      }),
    }

    const channel = emailChannel(mail)
    const result = await channel.send(
      { body: 'hi' },
      { to: 'u@example.com', from: 'noreply@example.com' },
    )

    expect(result).toEqual({
      ok: false,
      error: {
        message: 'provider 503',
        retryable: true,
        code: 'MailProviderError',
      },
    })
  })
})
