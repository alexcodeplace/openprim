// Runs inside workerd (vitest.cloudflare.config.ts), against the outbound service that config defines: the Workers
// runtime's own fetch, whose init validation is what a Node test with a stubbed fetch never sees.
import { describe, expect, it } from 'vitest'
import { OUTBOUND_MAX_TIMEOUT_MS, OutboundFetchError, outboundFetch, readBoundedBytes, readBoundedText } from './outbound-fetch.js'

const failure = async (promise: Promise<unknown>): Promise<unknown> => promise.then(() => 'resolved', (error: unknown) => error)

describe('outboundFetch in the Workers runtime', () => {
  it('workerd itself refuses redirect "error": the reason this module exists', async () => {
    const error = await failure(fetch('https://outbound.test/ok', { redirect: 'error' })) // redirect-error-allowed: proves workerd refuses it
    expect(error).toBeInstanceOf(TypeError)
    expect(String((error as Error).message)).toMatch(/redirect/i)
  })

  it('sends the request and resolves the answer', async () => {
    const response = await outboundFetch('https://outbound.test/echo', {
      method: 'POST', headers: { authorization: 'Bearer workerd-fixture', 'content-type': 'application/json' }, body: '{"a":1}',
    }, { timeoutMs: 10_000 })
    expect(response.status).toBe(200)
    expect(JSON.parse(await readBoundedText(response))).toEqual({ method: 'POST', authorization: 'Bearer workerd-fixture', body: '{"a":1}' })
  })

  it.each([301, 302, 303, 307, 308])('turns a %s into a redirect error and never reaches the redirect target', async status => {
    // The target answers 200: a followed redirect would resolve instead of rejecting.
    const error = await failure(outboundFetch('https://outbound.test/redirect/' + status, {
      method: 'POST', headers: { authorization: 'Bearer workerd-fixture' }, body: 'x',
    }))
    expect(error).toBeInstanceOf(OutboundFetchError)
    expect(error).toMatchObject({ code: 'redirect', status, retryable: false })
  })

  it('maps a request workerd cannot send to a network error', async () => {
    expect(await failure(outboundFetch('ftp://outbound.test/file'))).toMatchObject({ code: 'network', retryable: true })
  })

  it.each([
    ['a line break in a header', 'https://outbound.test/ok', { headers: { authorization: 'Bearer hidden-fixture\nX' } }],
    ['an address without a scheme', 'outbound.test/ok?key=hidden-fixture', {}],
  ])('says that a request can not be sent, for good and without quoting it: %s', async (_name, url, init) => {
    const error = await failure(outboundFetch(url, init))
    expect(error).toMatchObject({ code: 'invalid_request', retryable: false, message: 'outbound request is invalid' })
    expect((error as Error).cause).toBeUndefined()
  })

  it('maps the deadline to a deadline error', async () => {
    expect(await failure(outboundFetch('https://outbound.test/slow', {}, { timeoutMs: 50 }))).toMatchObject({ code: 'deadline' })
  })

  it('the request deadline ends at the response: a body sent late (200 at once, the rest after 1.5 s) still reads', { timeout: 10_000 }, async () => {
    const response = await outboundFetch('https://outbound.test/late-body', {}, { timeoutMs: 700 })
    expect(await readBoundedText(response)).toBe('first last')
  })

  it('the body read\'s own deadline cancels a late body', async () => {
    const response = await outboundFetch('https://outbound.test/late-body', {}, { timeoutMs: 5_000 })
    expect(await failure(readBoundedText(response, { timeoutMs: 50 }))).toMatchObject({ code: 'deadline' })
  })

  it('the signal of the request cancels a late body although the read was given none', async () => {
    const controller = new AbortController()
    const response = await outboundFetch('https://outbound.test/late-body', {}, { signal: controller.signal, timeoutMs: 5_000 })
    const reading = failure(readBoundedText(response))
    setTimeout(() => controller.abort(), 50)
    expect(await reading).toMatchObject({ code: 'canceled', retryable: false })
  })

  it('accepts a fractional timeoutMs (1.5)', async () => {
    expect((await outboundFetch('https://outbound.test/ok', {}, { timeoutMs: 1_000.5 })).status).toBe(200)
    expect(await failure(outboundFetch('https://outbound.test/slow', {}, { timeoutMs: 1.5 }))).toMatchObject({ code: 'deadline' })
  })

  it('bounds the body read', async () => {
    expect((await readBoundedBytes(await outboundFetch('https://outbound.test/bytes/2048'), { maxBytes: 2048 })).byteLength).toBe(2048)
    expect(await failure(readBoundedBytes(await outboundFetch('https://outbound.test/bytes/2049'), { maxBytes: 2048 })))
      .toMatchObject({ code: 'too_large' })
  })

  it('a transport that ignores its signal still ends at the deadline with the typed error', async () => {
    const deaf: typeof fetch = () => new Promise(resolve => setTimeout(() => resolve(new Response('late')), 400))
    const started = Date.now()
    expect(await failure(outboundFetch('https://outbound.test/ok', {}, { fetch: deaf, timeoutMs: 50 }))).toMatchObject({ code: 'deadline' })
    expect(Date.now() - started).toBeLessThan(350)
  })

  it('refuses a timeoutMs above 2^31 - 1 ms (it would fire at once where timers clamp it) and accepts the maximum', async () => {
    await expect(outboundFetch('https://outbound.test/ok', {}, { timeoutMs: 2 ** 31 })).rejects.toBeInstanceOf(RangeError)
    await expect(readBoundedBytes(new Response('x'), { timeoutMs: 2 ** 31 })).rejects.toBeInstanceOf(RangeError)
    const response = await outboundFetch('https://outbound.test/ok', {}, { timeoutMs: OUTBOUND_MAX_TIMEOUT_MS })
    expect(await readBoundedText(response, { timeoutMs: OUTBOUND_MAX_TIMEOUT_MS })).toBe('ok')
  })
})
