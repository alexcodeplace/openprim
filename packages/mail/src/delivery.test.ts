// Every field of a message, at every provider: it is in the request, or the message is refused. A field that is missing from the
// table below is a type error, so a new one cannot be forgotten. SES and Postmark go through their real SDKs.
import { SESv2Client } from '@aws-sdk/client-sesv2'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { brevoAttachments, postmarkAttachments, resendAttachments, sendgridAttachments, sesAttachments } from './attachments.js'
import { makeBrevoAdapter } from './brevo.js'
import { createMail, type MailAdapter, type MailMessage, type MailMessageWithAttachments } from './index.js'
import { makePostmarkAdapter } from './postmark.js'
import { makeResendAdapter } from './resend.js'
import { makeSendGridAdapter } from './sendgrid.js'
import { makeSesAdapter } from './ses.js'

const NOW = Date.parse('2026-12-24T12:00:00Z')
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }) })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const UUID = 'a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d'
type Field = keyof MailMessageWithAttachments
type Provider = 'resend' | 'ses' | 'postmark' | 'brevo' | 'sendgrid'
type Sent = { headers: Headers; body: Record<string, any> }

const message: Required<MailMessageWithAttachments> = {
  from: 'Example Shop <shop@example.com>',
  to: ['Ada <ada@example.com>', 'bob@example.com'],
  cc: 'Carol <carol@example.com>',
  bcc: ['Dan <dan@example.com>'],
  replyTo: 'Support <support@example.com>',
  subject: 'Your order',
  html: '<p>In HTML</p>',
  text: 'In text',
  // What @openprim/marketing puts on every campaign email, and one of the app's own.
  headers: { 'List-Unsubscribe': '<https://example.com/u/1>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click', 'X-Order': 'order-1042' },
  tags: { campaign: 'welcome' },
  idempotencyKey: UUID,
  attachments: [{ filename: 'invoice.pdf', contentType: 'application/pdf', content: new TextEncoder().encode('%PDF') }],
}
/** What must be somewhere in the request for each field. */
const parts: Record<Field, string[]> = {
  from: ['Example Shop', 'shop@example.com'],
  to: ['Ada', 'ada@example.com', 'bob@example.com'],
  cc: ['Carol', 'carol@example.com'],
  bcc: ['Dan', 'dan@example.com'],
  replyTo: ['Support', 'support@example.com'],
  subject: ['Your order'],
  html: ['<p>In HTML</p>'],
  text: ['In text'],
  headers: ['List-Unsubscribe', '<https://example.com/u/1>', 'List-Unsubscribe-Post', 'List-Unsubscribe=One-Click', 'X-Order', 'order-1042'],
  tags: ['campaign', 'welcome'],
  idempotencyKey: [UUID],
  attachments: ['invoice.pdf', btoa('%PDF')],
}
/** These providers have no idempotency key. MailMessage says so, and the README. */
const without: Record<Provider, Field[]> = { resend: [], ses: ['idempotencyKey'], postmark: ['idempotencyKey'], brevo: [], sendgrid: ['idempotencyKey'] }

type Answer = { status: number; body: unknown; headers?: Record<string, string> } | Error
const accepted: Answer = { status: 200, body: { id: '1', messageId: '1', MessageID: '1', MessageId: '1', ErrorCode: 0 } }

function providerWith(name: Provider, answer: Answer = accepted) {
  const sent: Sent[] = []
  const fetchImpl = (async (_url, init) => {
    sent.push({ headers: new Headers(init!.headers), body: JSON.parse(String(init!.body)) })
    if (answer instanceof Error) throw answer
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json', 'x-message-id': '1', ...answer.headers } })
  }) as typeof fetch
  vi.stubGlobal('fetch', fetchImpl)
  const client = new SESv2Client({
    region: 'eu-west-1',
    maxAttempts: 1,
    credentials: { accessKeyId: 'offline', secretAccessKey: 'offline' },
    requestHandler: { handle: async (request: { headers: Record<string, string>; body: Uint8Array }) => {
      sent.push({ headers: new Headers(request.headers), body: JSON.parse(new TextDecoder().decode(request.body)) })
      if (answer instanceof Error) throw answer
      return { response: { statusCode: answer.status, headers: { 'content-type': 'application/json', 'x-amzn-errortype': 'MessageRejected', ...answer.headers }, body: new TextEncoder().encode(JSON.stringify(answer.body)) } }
    } } as never,
  })
  const adapter = {
    resend: () => makeResendAdapter({ apiKey: 'key', fetchImpl, attachments: resendAttachments }),
    ses: () => makeSesAdapter({ region: 'eu-west-1', client, attachments: sesAttachments }),
    postmark: () => makePostmarkAdapter({ serverToken: 'token', attachments: postmarkAttachments }),
    brevo: () => makeBrevoAdapter({ apiKey: 'key', fetchImpl, attachments: brevoAttachments }),
    sendgrid: () => makeSendGridAdapter({ apiKey: 'key', fetchImpl, attachments: sendgridAttachments }),
  }[name]() as MailAdapter
  return { mail: createMail(adapter), sent }
}
/** Every name and text in a request. */
function texts(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (!value || typeof value !== 'object') return []
  return Object.entries(value).flatMap(([name, part]) => [name, ...texts(part)])
}
const failure = async (sending: Promise<unknown>) => {
  const error = await sending.then(() => undefined, (reason: unknown) => reason) as Error & { field?: string; cause?: unknown; retryable?: boolean }
  expect(error).toBeInstanceOf(Error)
  return error
}
const providers = Object.keys(without) as Provider[]

describe.each(providers)('%s', (name) => {
  it.each(Object.keys(parts) as Field[])('gets the field %s', async (field) => {
    const { mail, sent } = providerWith(name)
    await mail.send(message)
    expect(sent).toHaveLength(1)
    const all = [...texts(sent[0]!.body), ...sent[0]!.headers.values()]
    for (const part of parts[field]) expect([part, all.some((text) => text.includes(part))]).toEqual([part, !without[name].includes(field)])
  })

  const words = 'Address ada@example.com is blocked'
  it('says no without its words in our message, and keeps them in the cause', async () => {
    const body = { message: words, Message: words, ErrorCode: 406, errors: [{ message: words }] }
    const error = await failure(providerWith(name, { status: 422, body }).mail.send(message))
    expect(error).toMatchObject({ name: 'MailProviderError', provider: name, retryable: false, status: 422 })
    expect(error.message).toBe(name === 'resend' ? 'resend request failed' : `${name} request failed (422)`)
    const cause = JSON.stringify([error.cause, (error.cause as Error).message])
    if (name === 'resend') expect(error.cause).toEqual({ status: 422 }) // Its adapter never reads the words.
    else expect(cause).toContain(words)
  })

  it('does not answer, and the error of the network stays in the cause', async () => {
    const error = await failure(providerWith(name, new Error('connect to ada@example.com failed')).mail.send(message))
    expect(error).toMatchObject({ name: 'MailProviderError', provider: name, status: undefined })
    expect(error.message).not.toMatch(/@|connect/)
  })

  it('has had too many requests, which is worth another try', async () => {
    expect(await failure(providerWith(name, { status: 429, body: {} }).mail.send(message))).toMatchObject({ name: 'MailProviderError', retryable: true, status: 429 })
  })

  it('leaves out a header or a tag that is undefined, and refuses null', async () => {
    const { mail, sent } = providerWith(name)
    const some = { headers: { 'X-Order': 'order-1042', 'X-None': undefined }, tags: { campaign: 'welcome', none: undefined } }
    await mail.send({ ...message, ...some } as never)
    expect(texts(sent[0]!.body)).toEqual(expect.arrayContaining(['order-1042']))
    expect(JSON.stringify(sent[0]!.body)).not.toMatch(/none|undefined/i)
    for (const field of ['headers', 'tags']) {
      expect(await failure(mail.send({ ...message, [field]: { 'X-Order': null } } as never))).toMatchObject({ name: 'MailValidationError', field, message: `invalid ${field}` })
    }
    expect(sent).toHaveLength(1)
  })
})

describe('too many requests', () => {
  // Where each provider says how long to wait, with an answer that says 30 seconds.
  const waits: Record<Provider, Record<string, string> | undefined> = {
    resend: { 'retry-after': '30' },
    ses: undefined,
    postmark: undefined,
    brevo: { 'x-sib-ratelimit-reset': '30' },
    sendgrid: { 'x-ratelimit-reset': String(NOW / 1000 + 30) },
  }
  const answered = (name: Provider, status: number, headers?: Record<string, string>) =>
    failure(providerWith(name, { status, body: { message: 'slow down', Message: 'slow down', ErrorCode: 0 }, headers }).mail.send(message))

  it.each(providers)('%s is worth trying again, after the time it names', async (name) => {
    expect(await answered(name, 429, waits[name])).toMatchObject({ retryable: true, retryAfterMs: waits[name] && 30_000 })
  })

  it.each(['resend', 'brevo', 'sendgrid'] as const)('%s names no time, or none that makes sense', async (name) => {
    const [header] = Object.keys(waits[name]!)
    expect(await answered(name, 429)).toMatchObject({ retryable: true, retryAfterMs: undefined })
    for (const wrong of ['', 'soon', '0']) expect(await answered(name, 429, { [header!]: wrong })).toMatchObject({ retryable: true, retryAfterMs: undefined })
  })

  it('a time that has just passed is no wait', async () => {
    expect(await answered('sendgrid', 429, { 'x-ratelimit-reset': String(NOW / 1000 - 1) })).toMatchObject({ retryable: true, retryAfterMs: undefined })
  })

  it.each(['brevo', 'sendgrid'] as const)('%s sends the header with other answers too, where it means nothing', async (name) => {
    expect(await answered(name, 422, waits[name])).toMatchObject({ retryable: false, retryAfterMs: undefined })
  })

})

describe('headers at Amazon SES', () => {
  const send = (headers: Record<string, string>) => {
    const { mail, sent } = providerWith('ses')
    return { sending: mail.send({ ...message, headers }), sent }
  }
  it('go into the field that SES has for them', async () => {
    const { sending, sent } = send(message.headers)
    await sending
    expect(sent[0]!.body.Content.Simple.Headers).toEqual(Object.entries(message.headers).map(([Name, Value]) => ({ Name, Value })))
  })

  it.each(['BCC', 'cc', 'Content-Disposition', 'content-type', 'Date', 'From', 'Message-ID', 'MIME-Version', 'Reply-To', 'Return-Path', 'Subject', 'TO'])(
    'that SES sets itself are refused: %s', async (name) => {
      const { sending, sent } = send({ 'X-Order': '1', [name]: 'private value' })
      const error = await failure(sending)
      expect(error).toMatchObject({ name: 'MailValidationError', field: 'headers', message: `ses does not take the header ${name}` })
      expect(sent).toEqual([])
    })

  it.each([
    ['another alphabet', 'שלום'],
    ['a tab', 'a\tb'],
    ['more than 996 characters with the name', 'x'.repeat(990)],
  ])('with %s are refused', async (_, value) => {
    const { sending, sent } = send({ 'X-Order': value })
    expect(await failure(sending)).toMatchObject({ name: 'MailValidationError', field: 'headers', message: 'ses does not take the header X-Order' })
    expect(sent).toEqual([])
  })

  it('are 15 at most', async () => {
    const many = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, n) => [`X-${n}`, '1']))
    await expect(send(many(15)).sending).resolves.toMatchObject({ provider: 'ses' })
    const { sending, sent } = send(many(16))
    expect(await failure(sending)).toMatchObject({ name: 'MailValidationError', field: 'headers', message: 'ses takes at most 15 headers' })
    expect(sent).toEqual([])
  })
})

describe('tags', () => {
  const many = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, n) => [`t${n}`, '1']))
  it('are metadata at Postmark, and a list at Brevo and SendGrid', async () => {
    const tags = { campaign: 'welcome', kind: 'digest' }
    for (const [name, field, value] of [
      ['postmark', 'Metadata', tags],
      ['brevo', 'tags', ['campaign:welcome', 'kind:digest']],
      ['sendgrid', 'categories', ['campaign:welcome', 'kind:digest']],
    ] as const) {
      const { mail, sent } = providerWith(name)
      await mail.send({ ...message, tags })
      expect(sent[0]!.body[field]).toEqual(value)
      await mail.send({ ...message, tags: {} })
      expect(sent[1]!.body[field]).toBeUndefined()
    }
  })

  it.each([
    ['postmark', many(11), 'postmark takes at most 10 tags, with 20 characters in a name and 80 in a value'],
    ['postmark', { ['n'.repeat(21)]: '1' }, 'postmark takes at most 10 tags, with 20 characters in a name and 80 in a value'],
    ['postmark', { name: 'v'.repeat(81) }, 'postmark takes at most 10 tags, with 20 characters in a name and 80 in a value'],
    ['sendgrid', many(11), 'sendgrid takes at most 10 tags'],
  ] as const)('that %s cannot take are refused, not left out', async (name, tags, text) => {
    const { mail, sent } = providerWith(name)
    expect(await failure(mail.send({ ...message, tags }))).toMatchObject({ name: 'MailValidationError', field: 'tags', message: text })
    expect(sent).toEqual([])
  })

  it.each(['postmark', 'sendgrid'] as const)('ten are fine at %s', async (name) => {
    const { mail, sent } = providerWith(name)
    await mail.send({ ...message, tags: many(10) })
    expect(sent).toHaveLength(1)
  })
})

describe('names in one text with the address', () => {
  const named = {
    from: 'Acme, Inc. <shop@example.com>',
    to: ['Lovelace, Ada <ada@example.com>', 'Bob <bob@example.com>'],
    cc: 'לאבלייס, עדה <carol@example.com>',
    bcc: ['dan@example.com'],
    replyTo: 'תמיכה <support@example.com>',
  }

  it('have quotes at Postmark when there is punctuation in them, so that a list keeps its recipients', async () => {
    const { mail, sent } = providerWith('postmark')
    await mail.send({ ...message, ...named })
    expect(sent[0]!.body).toMatchObject({
      From: '"Acme, Inc." <shop@example.com>',
      To: '"Lovelace, Ada" <ada@example.com>,Bob <bob@example.com>',
      Cc: '"לאבלייס, עדה" <carol@example.com>',
      Bcc: 'dan@example.com',
      ReplyTo: 'תמיכה <support@example.com>',
    })
  })

  it('are encoded at Amazon SES when they are not in ASCII, and in quotes when there is punctuation in them', async () => {
    const { mail, sent } = providerWith('ses')
    await mail.send({ ...message, ...named })
    const { FromEmailAddress, Destination, ReplyToAddresses } = sent[0]!.body
    expect([FromEmailAddress, Destination.ToAddresses, Destination.BccAddresses]).toEqual([
      '"Acme, Inc." <shop@example.com>', ['"Lovelace, Ada" <ada@example.com>', 'Bob <bob@example.com>'], named.bcc,
    ])
    expect(Destination.CcAddresses).toEqual([expect.stringMatching(/^=\?UTF-8\?B\?[\w+/=]+\?= <carol@example\.com>$/)])
    expect(ReplyToAddresses).toEqual(['=?UTF-8?B?16rXnteZ15vXlA==?= <support@example.com>'])
  })
})

describe('names at Brevo and SendGrid', () => {
  it('are apart from the address', async () => {
    for (const [name, read] of [
      ['brevo', ({ sender, to, cc, bcc, replyTo }: Record<string, any>) => [sender, to, cc, bcc, replyTo]],
      ['sendgrid', ({ from, personalizations: [{ to, cc, bcc }], reply_to }: Record<string, any>) => [from, to, cc, bcc, reply_to]],
    ] as const) {
      const { mail, sent } = providerWith(name)
      await mail.send({ ...message, to: ['Ada <ada@example.com>', '<bob@example.com>', 'Eve <eve@example.com> '] })
      expect(read(sent[0]!.body)).toEqual([
        { name: 'Example Shop', email: 'shop@example.com' },
        [{ name: 'Ada', email: 'ada@example.com' }, { email: 'bob@example.com' }, { name: 'Eve', email: 'eve@example.com' }],
        [{ name: 'Carol', email: 'carol@example.com' }],
        [{ name: 'Dan', email: 'dan@example.com' }],
        { name: 'Support', email: 'support@example.com' },
      ])
    }
  })
})

it('a name of more than 70 characters is refused at Brevo, which takes no more', async () => {
  for (const field of ['from', 'to', 'cc', 'bcc', 'replyTo'] as const) {
    const { mail, sent } = providerWith('brevo')
    await mail.send({ ...message, [field]: `${'n'.repeat(70)} <ada@example.com>` })
    expect(await failure(mail.send({ ...message, [field]: `${'n'.repeat(71)} <ada@example.com>` })))
      .toMatchObject({ name: 'MailValidationError', field, message: 'brevo takes at most 70 characters in a name' })
    expect(sent).toHaveLength(1)
  }
})

it('Amazon SES says that it has had too many requests with a status of 400 too', async () => {
  const answered = (type: string) => failure(providerWith('ses', { status: 400, body: {}, headers: { 'x-amzn-errortype': type } }).mail.send(message))
  expect(await answered('ThrottlingException')).toMatchObject({ retryable: true, status: 400 })
  expect(await answered('SendingPausedException')).toMatchObject({ retryable: false, status: 400 })
})

describe('the idempotency key at Brevo', () => {
  const sentWith = async (changes: Partial<MailMessage>) => {
    const { mail, sent } = providerWith('brevo')
    await mail.send({ ...message, ...changes })
    expect(sent[0]!.headers.has('idempotency-key')).toBe(false)
    return sent[0]!.body.headers as Record<string, string> | undefined
  }

  it('is one of the headers in the body, where Brevo reads it', async () => {
    expect(await sentWith({})).toEqual({ ...message.headers, idempotencyKey: UUID })
    expect(await sentWith({ headers: undefined })).toEqual({ idempotencyKey: UUID })
    expect(await sentWith({ idempotencyKey: undefined })).toEqual(message.headers)
    expect(await sentWith({ idempotencyKey: undefined, headers: undefined })).toBeUndefined()
  })

  // https://developers.brevo.com/docs/heterogenous-versions-batch-emails: "the API returns a `duplicate_parameter` error and
  // does not process the request" for a key that was used within the last 30 minutes.
  const repeated: Answer = { status: 400, body: { code: 'duplicate_parameter', message: 'words' } }
  it('that Brevo has had in the last 30 minutes is no failure, and not sent either', async () => {
    const { mail, sent } = providerWith('brevo', repeated)
    expect(await mail.send(message)).toEqual({ id: UUID, provider: 'brevo', duplicate: true })
    expect(sent).toHaveLength(1)
  })

  it('has to be there for that, and other refusals stay errors', async () => {
    expect(await failure(providerWith('brevo', repeated).mail.send({ ...message, idempotencyKey: undefined }))).toMatchObject({ name: 'MailProviderError', retryable: false })
    expect(await failure(providerWith('brevo', { status: 400, body: { code: 'invalid_parameter' } }).mail.send(message))).toMatchObject({ name: 'MailProviderError', retryable: false })
  })

  it('is a UUID, as Brevo wants it, and the same one for the same key', async () => {
    const key = async (idempotencyKey: string) => (await sentWith({ idempotencyKey }))!.idempotencyKey
    const first = await key('receipt-1042')
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(await key('receipt-1042')).toBe(first)
    expect(await key('receipt-1043')).not.toBe(first)
    expect(await key('0194a6c2-7b1e-7c3a-9d2f-3e4f5a6b7c8d')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4/) // version 7
  })
})

describe('an address that is not one', () => {
  it.each(['from', 'to', 'cc', 'bcc', 'replyTo'] as const)('is not repeated in the error: %s', async (field) => {
    const { mail, sent } = providerWith('resend')
    expect(await failure(mail.send({ ...message, [field]: 'private person' }))).toMatchObject({ name: 'MailValidationError', field, message: `invalid address in ${field}` })
    expect(sent).toEqual([])
  })

  it('has its place in the list in the error', async () => {
    const { mail } = providerWith('resend')
    expect(await failure(mail.send({ ...message, to: ['ada@example.com', 'private person'] }))).toMatchObject({ field: 'to', message: 'invalid address in to[1]' })
  })
})
