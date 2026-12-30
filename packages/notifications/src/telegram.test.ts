import { describe, expect, it, vi } from 'vitest'
import { notify } from './index.js'
import { telegramChannel, type TelegramChannelOpts } from './telegram.js'

const botToken = '1:test-token'

/** A Telegram that gives these answers, one for each request. */
function telegram(answers: [status: number, body: unknown][], opts: Partial<TelegramChannelOpts> = {}) {
  const sent: { url: string; body: Record<string, unknown> }[] = []
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), body: JSON.parse(String(init?.body)) })
    const [status, body] = answers[sent.length - 1]!
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
  })
  return { channel: telegramChannel({ botToken, fetch, ...opts }), sent }
}

const delivered: [number, unknown] = [200, { ok: true, result: { message_id: 42 } }]

describe('telegramChannel', () => {
  it('sends the subject and the body as plain text, without a link preview', async () => {
    const { channel, sent } = telegram([delivered])
    expect(await channel.send({ subject: 'Order <7>', body: '*On* its way', html: '<b>no</b>' }, { chatId: -100123, topicId: 5 }))
      .toEqual({ ok: true, id: '42' })
    expect(sent).toEqual([{
      url: 'https://api.telegram.org/bot1:test-token/sendMessage',
      body: { chat_id: -100123, message_thread_id: 5, text: 'Order <7>\n*On* its way', link_preview_options: { is_disabled: true } },
    }])
  })

  it('sends the body alone without a subject, and takes a text and a preview of your own', async () => {
    const plain = telegram([delivered])
    await plain.channel.send({ body: 'hi' }, { chatId: '@example' })
    expect(plain.sent[0]?.body).toMatchObject({ chat_id: '@example', text: 'hi' })
    const own = telegram([delivered], { linkPreview: true, text: ({ body }) => `> ${body}` })
    await own.channel.send({ subject: 'left out', body: 'hi' }, { chatId: 1 })
    expect(own.sent[0]?.body).toMatchObject({ text: '> hi', link_preview_options: { is_disabled: false } })
  })

  it('cuts a text at the limit, and never through an emoji', async () => {
    const { channel, sent } = telegram([delivered, delivered, delivered])
    for (const body of ['a'.repeat(4096), 'a'.repeat(4097), 'a'.repeat(4094) + '😀😀']) await channel.send({ body }, { chatId: 1 })
    expect(sent.map(({ body }) => body.text)).toEqual(['a'.repeat(4096), 'a'.repeat(4095) + '…', 'a'.repeat(4094) + '…'])
  })

  it('follows a group that has become a supergroup, once', async () => {
    const moved: [number, unknown] = [400, { ok: false, description: 'Bad Request: group chat was upgraded to a supergroup chat', parameters: { migrate_to_chat_id: -1009 } }]
    const { channel, sent } = telegram([moved, delivered])
    expect(await channel.send({ body: 'hi' }, { chatId: -9 })).toEqual({ ok: true, id: '42' })
    expect(sent.map(({ body }) => body.chat_id)).toEqual([-9, -1009])
    const loop = telegram([moved, moved])
    expect(await loop.channel.send({ body: 'hi' }, { chatId: -9 })).toMatchObject({ ok: false, error: { retryable: false } })
    expect(loop.sent).toHaveLength(2)
  })

  it.each([
    [429, { ok: false, description: 'Too Many Requests: retry after 7', parameters: { retry_after: 7 } }, { code: 'rate_limited', retryable: true, retryAfterMs: 7000 }],
    [401, { ok: false, description: 'Unauthorized' }, { code: 'invalid_credentials', retryable: false }],
    [404, { ok: false, description: 'Not Found' }, { code: 'invalid_credentials', retryable: false }],
    [403, { ok: false, description: 'Forbidden: bot was blocked by the user' }, { code: 'invalid_recipient', retryable: false }],
    [400, { ok: false, description: 'Bad Request: chat not found' }, { code: 'invalid_recipient', retryable: false }],
  ])('says why Telegram refused: %i %o', async (status, answer, error) => {
    const { channel } = telegram([[status, answer]])
    expect(await channel.send({ body: 'hi' }, { chatId: 1 }))
      .toEqual({ ok: false, error: { message: `telegram returned ${status}: ${answer.description}`, ...error } })
  })

  it('has no code for another refusal, and tries again after an outage without a readable answer', async () => {
    const { channel } = telegram([[400, { ok: false, description: 'Bad Request: message text is empty' }], [502, '<html>']])
    expect(await channel.send({ body: '' }, { chatId: 1 }))
      .toEqual({ ok: false, error: { message: 'telegram returned 400: Bad Request: message text is empty', retryable: false } })
    expect(await channel.send({ body: 'hi' }, { chatId: 1 }))
      .toEqual({ ok: false, error: { message: 'telegram returned 502', retryable: true } })
  })

  it('counts a message as sent when only the answer is unreadable', async () => {
    const { channel } = telegram([[200, 'cut o'], [200, 'null']])
    expect(await channel.send({ body: 'hi' }, { chatId: 1 })).toEqual({ ok: true })
    expect(await channel.send({ body: 'hi' }, { chatId: 1 })).toEqual({ ok: true })
  })

  it.each([undefined, null, {}, { chatId: ' ' }, { chatId: Number.NaN }, '123'])('sends nothing without a chat: %o', async (recipient) => {
    const { channel, sent } = telegram([])
    expect(await channel.send({ body: 'hi' }, recipient))
      .toEqual({ ok: false, error: { message: 'telegram needs a chatId', code: 'invalid_recipient', retryable: false } })
    expect(sent).toHaveLength(0)
  })

  it('never shows the token', async () => {
    const fetch = async (url: string | URL | Request) => { throw new TypeError(`fetch failed: ${String(url)}`) }
    const result = await telegramChannel({ botToken, fetch }).send({ body: 'hi' }, { chatId: 1 })
    expect(result).toEqual({ ok: false, error: { message: 'outbound request failed', retryable: true } })
    for (const bad of ['', 'secret', '1:secret/../x', '1:secret\n', undefined as unknown as string]) {
      expect(() => telegramChannel({ botToken: bad })).toThrow(new TypeError('botToken is not a Telegram bot token'))
    }
  })

  it('works as a channel of notify', async () => {
    const { channel, sent } = telegram([delivered])
    const results = await notify(
      {
        id: 'order-7', type: 'order.shipped', userId: 'user-1', data: { number: '7' },
        template: { subject: 'Order {{number}} is on its way', body: 'Follow it in your account.' },
        recipients: { telegram: { chatId: 1 } },
      },
      { adapters: [channel], preferences: { getEnabledChannels: async () => ['telegram'] }, dedup: { seen: async () => false, mark: async () => {} } },
    )
    expect(results).toEqual([{ channel: 'telegram', status: 'sent', id: '42' }])
    expect(sent[0]?.body.text).toBe('Order 7 is on its way\nFollow it in your account.')
  })
})
