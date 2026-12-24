import { afterEach, describe, expect, it, vi } from 'vitest'
import { resend } from './resend.js'
import type { MailMessage } from './index.js'

const key = 'offline-adapter-fixture'
const message = (): MailMessage => ({ from: 'Operator <from@example.com>', to: ['one@example.com','two@example.com'],
  cc: 'copy@example.com', bcc: ['blind@example.com'], replyTo: 'reply@example.com', subject: 'Original subject',
  text: 'Original body', html: '<p>Original body</p>', headers: { 'X-Original': 'mail-only' },
  tags: { source: 'native' }, idempotencyKey: 'original-mail:0001' })
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks() })

describe('original private Resend transport', () => {
  it('keeps one bounded native request and exact original message key', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({ id: 'message-original', ignored: 'extra' }))
    vi.stubGlobal('fetch', fetcher)
    expect(await resend(key).send(message())).toEqual({ id: 'message-original', provider: 'resend' })
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [url, init] = fetcher.mock.calls[0]!
    expect(url).toBe('https://api.resend.com/emails')
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'manual' })
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + key)
    expect(new Headers(init?.headers).get('idempotency-key')).toBe('original-mail:0001')
    expect(JSON.parse(String(init?.body))).toMatchObject({ reply_to: 'reply@example.com', headers: { 'X-Original': 'mail-only' }, tags: [{ name: 'source', value: 'native' }] })
  })
  it('keeps provider diagnostics out of console and the returned typed failure', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({ name: 'application_error', message: 'sensitive fixture diagnostic' }, 503))
    vi.stubGlobal('fetch', fetcher)
    let error: unknown
    try { await resend(key).send(message()) } catch (value) { error = value }
    expect(logged).not.toHaveBeenCalled()
    expect(error).toMatchObject({ name: 'MailProviderError', provider: 'resend', message: 'resend request failed', retryable: true, cause: { status: 503 } })
    expect(JSON.stringify(error)).not.toContain('sensitive fixture diagnostic')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it.each([
    () => new Response('{"id":"original"}', { headers: { 'content-type': 'text/html' } }),
    () => new Response('{"id":"original"}', { headers: { 'content-type': 'application/json', 'content-length': '70000' } }),
    () => json({ id: 'original', padding: 'x'.repeat(65536) }),
    () => new Response(new Uint8Array([123,34,105,100,34,58,34,192,175,34,125]), { headers: { 'content-type': 'application/json' } }),
    () => json({ id: 'a'.repeat(256) }),
    () => json({ id: 'bad identifier' }),
  ])('rejects invalid or unbounded acknowledgment', async source => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(source()))
    await expect(resend(key).send(message())).rejects.toMatchObject({
      name: 'MailProviderError', provider: 'resend', message: 'resend invalid response', retryable: true })
  })
  it('requires the explicit key instead of adopting an ambient value', () => {
    vi.stubEnv('RESEND_API_KEY', 'offline-ambient-fixture')
    expect(() => resend('')).toThrow(expect.objectContaining({ name: 'MailValidationError', field: 'apiKey' }))
  })
  it('keeps the fixed endpoint despite ambient SDK settings', async () => {
    vi.stubEnv('RESEND_BASE_URL', 'https://other.example')
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({ id: 'original' })); vi.stubGlobal('fetch', fetcher)
    await resend(key).send(message())
    expect(fetcher.mock.calls[0]![0]).toBe('https://api.resend.com/emails')
  })
  it('refuses malformed original idempotency input before I/O', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({ id: 'original' })); vi.stubGlobal('fetch', fetcher)
    await expect(resend(key).send({ ...message(), idempotencyKey: 'x'.repeat(257) }))
      .rejects.toMatchObject({ name: 'MailValidationError', field: 'idempotencyKey' })
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('captures explicit configuration and request bytes before later caller mutation', async () => {
    let resolve!: (value: Response) => void
    const chosen = vi.fn<typeof fetch>(() => new Promise(done => { resolve = done }))
    const unused = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', unused)
    const options = { fetch: chosen }, input = message()
    const adapter = resend(key, options)
    options.fetch = unused
    const pending = adapter.send(input)
    input.text = 'later edit'; input.to = 'later@example.com'; input.idempotencyKey = 'later-key'
    resolve(json({ id: 'original' })); await pending
    expect(chosen).toHaveBeenCalledTimes(1); expect(unused).not.toHaveBeenCalled()
    const request = chosen.mock.calls[0]![1]!
    expect(new Headers(request.headers).get('authorization')).toBe('Bearer ' + key)
    expect(new Headers(request.headers).get('idempotency-key')).toBe('original-mail:0001')
    expect(JSON.parse(String(request.body))).toMatchObject({ text: 'Original body', to: ['one@example.com','two@example.com'] })
    expect(() => resend(key, { fetch: null as never })).toThrow(expect.objectContaining({ name: 'MailValidationError', field: 'fetch' }))
  })
  it('maps a network rejection without exposing its message or retrying', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error('sensitive network diagnostic'))
    await expect(resend(key, { fetch: fetcher }).send(message())).rejects.toMatchObject({
      name: 'MailProviderError', message: 'resend request unavailable', provider: 'resend', retryable: true, cause: undefined })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('cancels an oversized streamed acknowledgment at its original byte boundary', async () => {
    const cancelled = vi.fn()
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(65537)) }, cancel: cancelled })
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(stream, { headers: { 'content-type': 'application/json' } }))
    await expect(resend(key, { fetch: fetcher }).send(message())).rejects.toHaveProperty('message', 'resend invalid response')
    expect(cancelled).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

})
