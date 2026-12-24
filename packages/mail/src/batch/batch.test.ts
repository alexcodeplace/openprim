import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { postmarkAttachments } from '../attachments.js'
import type { MailMessageWithAttachments } from '../index.js'
import { makePostmarkBatch } from './postmark.js'
import { makeResendBatch, type MailBatchResult } from './resend.js'

afterEach(() => { vi.unstubAllGlobals() })

const message = (n: number) => ({ from: 'from@example.com', to: `to${n}@example.com`, subject: `Subject ${n}`, text: `Text ${n}` })
const messages = (count: number) => Array.from({ length: count }, (_, n) => message(n))
const json = (body: unknown, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
type Call = { url: string; headers: Headers; body: Record<string, unknown>[] }
/** A provider that answers each request with what `answer` makes of it. */
function provider(answer: (call: Call, number: number) => Response) {
  const calls: Call[] = []
  const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
    const call = { url: String(url), headers: new Headers(init!.headers), body: JSON.parse(String(init!.body)) as Record<string, unknown>[] }
    calls.push(call)
    return answer(call, calls.length)
  })
  return { fetchImpl, calls }
}
const errorTexts = (results: MailBatchResult[]) => results.map((result) => (result.ok ? '' : result.error.message)).join()
const ids = (results: MailBatchResult[]) => results.map((result) => (result.ok ? result.id : result.error.name))

describe('Resend', () => {
  /** Resend names an email by its subject here, and refuses the ones whose text says so. */
  const resend = ({ body }: Call) => {
    const refused = body.flatMap(({ text }, index) => (text === 'refuse' ? [{ index, message: 'private to@example.com' }] : []))
    return json({ data: body.filter(({ text }) => text !== 'refuse').map(({ subject }) => ({ id: String(subject).replace(' ', '-') })), ...(refused.length ? { errors: refused } : {}) })
  }

  it('sends one request and says per message what became of it', async () => {
    const { fetchImpl, calls } = provider(resend)
    const batch = makeResendBatch({ apiKey: 'key', fetchImpl })
    const results = await batch.send([message(0), { ...message(1), text: 'refuse' }, { ...message(2), replyTo: 'reply@example.com', tags: { kind: 'digest' } }], { idempotencyKey: 'digest-1' })
    expect(ids(results)).toEqual(['Subject-0', 'MailProviderError', 'Subject-2'])
    expect(results[1]).toMatchObject({ ok: false, error: { provider: 'resend', retryable: false, message: 'resend refused this email', cause: { message: 'private to@example.com' } } })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe('https://api.resend.com/emails/batch')
    expect(Object.fromEntries(['authorization', 'idempotency-key', 'x-batch-validation'].map((name) => [name, calls[0]!.headers.get(name)])))
      .toEqual({ authorization: 'Bearer key', 'idempotency-key': 'digest-1', 'x-batch-validation': 'permissive' })
    expect(calls[0]!.body).toEqual([
      { from: 'from@example.com', to: ['to0@example.com'], subject: 'Subject 0', text: 'Text 0' },
      { from: 'from@example.com', to: ['to1@example.com'], subject: 'Subject 1', text: 'refuse' },
      { from: 'from@example.com', to: ['to2@example.com'], subject: 'Subject 2', text: 'Text 2', reply_to: 'reply@example.com', tags: [{ name: 'kind', value: 'digest' }] },
    ])
  })

  it('splits at 100 with a key for each request, the same ones on the next try', async () => {
    const { fetchImpl, calls } = provider((call, number) => (number === 2 ? json({}, 503) : resend(call)))
    const batch = makeResendBatch({ apiKey: 'key', fetchImpl })
    const first = await batch.send(messages(250), { idempotencyKey: 'digest-1' })
    expect(calls.map(({ body }) => body.length)).toEqual([100, 100, 50])
    expect(first.map(({ ok }) => ok)).toEqual([...Array(100).fill(true), ...Array(100).fill(false), ...Array(50).fill(true)])
    expect(first[150]).toMatchObject({ error: { name: 'MailProviderError', retryable: true, cause: { status: 503 } } })
    expect(first[249]).toEqual({ ok: true, id: 'Subject-249', provider: 'resend' })
    await batch.send(messages(250), { idempotencyKey: 'digest-1' })
    expect(calls.map(({ headers }) => headers.get('idempotency-key'))).toEqual(['digest-1', 'digest-1/2', 'digest-1/3', 'digest-1', 'digest-1/2', 'digest-1/3'])
    expect(calls[4]!.body).toEqual(calls[1]!.body)
  })

  it('stops when Resend has had too many requests, and says which emails to send again and when', async () => {
    const { fetchImpl, calls } = provider((call, number) => (number === 2 ? json({ name: 'rate_limit_exceeded' }, 429, { 'retry-after': '2' }) : resend(call)))
    const batch = makeResendBatch({ apiKey: 'key', fetchImpl })
    const results = await batch.send(messages(350), { idempotencyKey: 'digest-1' })
    expect(calls).toHaveLength(2)
    expect(results.map(({ ok }) => ok)).toEqual([...Array(100).fill(true), ...Array(250).fill(false)])
    for (const place of [100, 200, 349]) expect(results[place]).toMatchObject({ error: { retryable: true, retryAfterMs: 2000 } })
    const again = await batch.send(messages(350), { idempotencyKey: 'digest-1' })
    expect(again.every(({ ok }) => ok)).toBe(true)
    expect(calls.slice(2).map(({ headers }) => headers.get('idempotency-key'))).toEqual(['digest-1', 'digest-1/2', 'digest-1/3', 'digest-1/4'])
  })

  it('keeps back what is not right and sends the rest, each answer at the place of its message', async () => {
    const { fetchImpl, calls } = provider(resend)
    const file = { filename: 'a.pdf', content: new Uint8Array(1) }
    const results = await makeResendBatch({ apiKey: 'key', fetchImpl }).send([
      { ...message(0), to: 'private address' }, message(1), { ...message(2), idempotencyKey: 'own' } as never, { ...message(3), attachments: [file] } as never, null as never, message(5),
    ])
    expect(ids(results)).toEqual(['MailValidationError', 'Subject-1', 'MailValidationError', 'MailValidationError', 'MailValidationError', 'Subject-5'])
    expect(results.map((result) => (result.ok ? '' : (result.error as { field?: string }).field)))
      .toEqual(['messages[0].to', '', 'messages[2].idempotencyKey', 'messages[3].attachments', 'messages[4]', ''])
    expect(results[0]).toMatchObject({ error: { message: 'messages[0]: invalid address in to' } })
    expect(calls.map(({ body }) => body.length)).toEqual([2])
  })

  it('takes a message whose list of files is empty', async () => {
    const { fetchImpl } = provider(resend)
    expect(ids(await makeResendBatch({ apiKey: 'key', fetchImpl }).send([{ ...message(0), attachments: [] } as never]))).toEqual(['Subject-0'])
  })

  it('when Resend refuses the whole request, every message of it says so', async () => {
    const { fetchImpl } = provider(() => json({ message: 'private to@example.com' }, 422))
    const results = await makeResendBatch({ apiKey: 'key', fetchImpl }).send(messages(3))
    expect(results).toHaveLength(3)
    for (const result of results) expect(result).toMatchObject({ ok: false, error: { name: 'MailProviderError', retryable: false, cause: { status: 422, message: 'private to@example.com' } } })
    expect(errorTexts(results)).not.toMatch(/private|@/)
  })

  it.each([
    ['too few IDs', { data: [{ id: 'a' }] }],
    ['an ID that is none', { data: [{ id: 'a' }, { id: 'b c' }] }],
    ['a refusal of a message that is not there', { data: [{ id: 'a' }], errors: [{ index: 2 }] }],
    ['the same refusal twice', { data: [], errors: [{ index: 0 }, { index: 0 }] }],
    ['no list', { data: 'a' }],
    ['nothing', null],
  ])('does not guess which email got which ID: %s', async (_, body) => {
    const { fetchImpl } = provider(() => json(body))
    const results = await makeResendBatch({ apiKey: 'key', fetchImpl }).send(messages(2))
    expect(results).toHaveLength(2)
    for (const result of results) expect(result).toMatchObject({ ok: false, error: { message: 'resend invalid response', retryable: true } })
  })

  it('reads the answer too when refused messages keep their place in the list of IDs', async () => {
    const { fetchImpl } = provider(() => json({ data: [{ id: 'a' }, {}, { id: 'c' }], errors: [{ index: 1 }] }))
    expect(ids(await makeResendBatch({ apiKey: 'key', fetchImpl }).send(messages(3)))).toEqual(['a', 'MailProviderError', 'c'])
  })

  it('makes no request for an empty list, and throws for what is no list or no key', async () => {
    const { fetchImpl } = provider(resend)
    const batch = makeResendBatch({ apiKey: 'key', fetchImpl })
    expect(await batch.send([])).toEqual([])
    await expect(batch.send(message(0) as never)).rejects.toMatchObject({ name: 'MailValidationError', field: 'messages' })
    for (const idempotencyKey of ['', 'a b', 'x'.repeat(241)]) {
      await expect(batch.send(messages(1), { idempotencyKey })).rejects.toMatchObject({ name: 'MailValidationError', field: 'idempotencyKey' })
    }
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(() => makeResendBatch({ apiKey: '' })).toThrow(expect.objectContaining({ name: 'MailValidationError', field: 'apiKey' }))
  })
})

describe('Postmark, through its own SDK', () => {
  const postmark = ({ body }: Call) => json(body.map(({ Subject, TextBody }) => TextBody === 'refuse'
    ? { ErrorCode: 406, Message: 'Found inactive addresses: private@example.com' }
    : { ErrorCode: 0, Message: 'OK', MessageID: String(Subject).replace(' ', '-'), SubmittedAt: '2026-12-23T00:00:00Z', To: 'x' }))
  const stubbed = (answer: (call: Call, number: number) => Response) => {
    const { fetchImpl, calls } = provider(answer)
    vi.stubGlobal('fetch', fetchImpl)
    return calls
  }

  it('sends one request and says per message what became of it', async () => {
    const calls = stubbed(postmark)
    const results = await makePostmarkBatch({ serverToken: 'token' }).send([message(0), { ...message(1), text: 'refuse' }, message(2)])
    expect(ids(results)).toEqual(['Subject-0', 'MailProviderError', 'Subject-2'])
    expect(results[1]).toMatchObject({ error: { provider: 'postmark', retryable: false, message: 'postmark refused this email', cause: { code: 406, message: 'Found inactive addresses: private@example.com' } } })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe('https://api.postmarkapp.com/email/batch')
    expect(calls[0]!.headers.get('x-postmark-server-token')).toBe('token')
    expect(calls[0]!.body[0]).toEqual({ From: 'from@example.com', To: 'to0@example.com', Subject: 'Subject 0', TextBody: 'Text 0' })
  })

  it('sends each of them on the message stream that the app names', async () => {
    const calls = stubbed(postmark)
    await makePostmarkBatch({ serverToken: 'token', messageStream: 'broadcast' }).send(messages(2))
    expect(calls[0]!.body.map(({ MessageStream }) => MessageStream)).toEqual(['broadcast', 'broadcast'])
  })

  it('splits at 500', async () => {
    const calls = stubbed(postmark)
    const results = await makePostmarkBatch({ serverToken: 'token' }).send(messages(501))
    expect(calls.map(({ body }) => body.length)).toEqual([500, 1])
    expect(results.at(-1)).toEqual({ ok: true, id: 'Subject-500', provider: 'postmark' })
  })

  it('splits at 50 MB, and refuses only the message whose own files are too large', async () => {
    const calls = stubbed(postmark)
    const batch = makePostmarkBatch({ serverToken: 'token', attachments: postmarkAttachments })
    const withFile = (n: number, bytes: number) => ({ ...message(n), attachments: [{ filename: 'a.bin', content: new Uint8Array(bytes) }] })
    const results = await batch.send([...Array.from({ length: 7 }, (_, n) => withFile(n, 6_000_000)), withFile(7, 9_000_000)])
    expect(calls.map(({ body }) => body.length)).toEqual([6, 1])
    expect(results.map(({ ok }) => ok)).toEqual([true, true, true, true, true, true, true, false])
    expect(results[7]).toMatchObject({ error: { name: 'MailValidationError', field: 'messages[7].attachments' } })
  })

  it.each([[401, false], [429, true], [500, true]])('a %s for the whole request reaches every message', async (status, retryable) => {
    stubbed(() => json({ ErrorCode: 10, Message: 'private@example.com' }, status))
    const results = await makePostmarkBatch({ serverToken: 'token' }).send(messages(2))
    for (const result of results) expect(result).toMatchObject({ ok: false, error: { message: `postmark request failed (${status})`, retryable, cause: { statusCode: status } } })
  })

  it('stops when Postmark has had too many requests', async () => {
    const calls = stubbed(() => json({ ErrorCode: 0, Message: 'slow down' }, 429))
    const results = await makePostmarkBatch({ serverToken: 'token' }).send(messages(501))
    expect(calls).toHaveLength(1)
    expect(results.at(-1)).toMatchObject({ error: { retryable: true, retryAfterMs: undefined } })
  })

  // Postmark has no key against sending twice, and the emails of a request without a usable answer may be on their way.
  it('no answer is not retried, as with a single email, and a wrong one is not guessed at', async () => {
    stubbed(() => { throw new Error('private socket') })
    expect((await makePostmarkBatch({ serverToken: 'token' }).send(messages(1)))[0]).toMatchObject({ error: { message: 'postmark request failed', retryable: false } })
    stubbed(() => json([]))
    expect((await makePostmarkBatch({ serverToken: 'token' }).send(messages(1)))[0]).toMatchObject({ error: { message: 'postmark invalid response', retryable: false } })
  })

  it('has no idempotency key, so one is refused and not dropped', async () => {
    const calls = stubbed(postmark)
    const [result] = await makePostmarkBatch({ serverToken: 'token' }).send([{ ...message(0), idempotencyKey: 'own' } as never])
    expect(result).toMatchObject({ ok: false, error: { name: 'MailValidationError', field: 'messages[0].idempotencyKey' } })
    expect(calls).toEqual([])
  })
})

describe('types', () => {
  type Item<B extends { send(list: never): unknown }> = Parameters<B['send']>[0] extends readonly (infer M)[] ? M : never
  it('say what a batch cannot carry', () => {
    expectTypeOf<MailMessageWithAttachments>().not.toExtend<Item<ReturnType<typeof makeResendBatch>>>()
    expectTypeOf<{ from: string; to: string; subject: string; idempotencyKey: string }>().not.toExtend<Item<ReturnType<typeof makeResendBatch>>>()
    // Postmark's takes the messages and nothing else: there is no idempotency key to pass.
    expectTypeOf<Parameters<ReturnType<typeof makePostmarkBatch>['send']>['length']>().toEqualTypeOf<1>()
  })
})
