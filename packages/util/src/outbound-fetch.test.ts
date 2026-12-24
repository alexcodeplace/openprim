import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { inspect } from 'node:util'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  isOutboundFetchError, isRedirectResponse, OUTBOUND_MAX_BYTES, OutboundFetchError, outboundFetch, readBoundedBytes, readBoundedText,
  OUTBOUND_MAX_TIMEOUT_MS, remainingMs,
} from './outbound-fetch.js'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const failure = async (promise: Promise<unknown>): Promise<unknown> => promise.then(() => 'resolved', (error: unknown) => error)

describe('outboundFetch (Node)', () => {
  it('sends one request with redirect manual, whatever the init asked, and resolves a non-redirect answer', async () => {
    const transport = vi.fn<typeof fetch>(async () => new Response('fine', { status: 200 }))
    // redirect-error-allowed: the caller's own redirect is overridden, never sent.
    const init = { method: 'POST', headers: { authorization: 'Bearer secret-fixture' }, body: '{}', redirect: 'error' } as RequestInit // redirect-error-allowed
    const response = await outboundFetch('https://api.example.test/v1', init, { fetch: transport })
    expect(await response.text()).toBe('fine')
    expect(transport).toHaveBeenCalledTimes(1)
    const [url, sent] = transport.mock.calls[0]!
    expect(url).toBe('https://api.example.test/v1')
    expect(sent).toMatchObject({ method: 'POST', body: '{}', redirect: 'manual' })
    expect(sent?.redirect).not.toBe('error')
    expect(sent?.signal).toBeUndefined()
  })

  it('uses the global fetch when no transport is given, read at call time', async () => {
    const transport = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', transport)
    expect((await outboundFetch('https://api.example.test/')).status).toBe(204)
    expect(transport.mock.calls[0]![1]).toMatchObject({ redirect: 'manual' })
  })

  it.each([400, 401, 404, 429, 500, 503])('resolves a %s answer for the caller to judge', async status => {
    const response = await outboundFetch('https://api.example.test/', {}, { fetch: async () => new Response('x', { status }) })
    expect(response.status).toBe(status)
  })

  it.each([300, 301, 302, 303, 307, 308])('turns a %s answer into a redirect error, cancels its body and follows nothing', async status => {
    const cancel = vi.fn(async () => undefined)
    const body = new ReadableStream({ start: controller => controller.enqueue(new TextEncoder().encode('moved')), cancel })
    const transport = vi.fn<typeof fetch>(async () => new Response(body, { status, headers: { location: 'https://elsewhere.test/private-target' } }))
    const error = await failure(outboundFetch('https://api.example.test/', { headers: { 'x-api-key': 'key-fixture' } }, { fetch: transport }))
    expect(error).toBeInstanceOf(OutboundFetchError)
    expect(error).toMatchObject({ name: 'OutboundFetchError', code: 'redirect', status, retryable: false })
    expect(JSON.stringify(error) + String((error as Error).message)).not.toMatch(/private-target|key-fixture/)
    expect(transport).toHaveBeenCalledTimes(1)
    expect(cancel).toHaveBeenCalled()
  })

  it('treats a bodyless 304 as a redirect answer too: any 3xx is', async () => {
    expect(await failure(outboundFetch('https://api.example.test/', {}, { fetch: async () => new Response(null, { status: 304 }) })))
      .toMatchObject({ code: 'redirect', status: 304 })
  })

  it('turns an opaque redirect (a browser runtime\'s manual answer, status 0) into a redirect error', async () => {
    const opaque = { type: 'opaqueredirect', status: 0, ok: false, body: null, headers: new Headers() } as unknown as Response
    expect(isRedirectResponse(opaque)).toBe(true)
    const error = await failure(outboundFetch('https://api.example.test/', {}, { fetch: async () => opaque }))
    expect(error).toMatchObject({ code: 'redirect', status: 0 })
  })

  it('maps a transport rejection to a retryable network error without its text, the original kept as cause', async () => {
    const thrown = new TypeError('socket detail fixture')
    const error = await failure(outboundFetch('https://api.example.test/', {}, { fetch: async () => { throw thrown } }))
    expect(error).toMatchObject({ code: 'network', retryable: true, message: 'outbound request failed' })
    expect(String((error as Error).message)).not.toContain('socket detail fixture')
    expect((error as Error).cause).toBe(thrown)
    expect(JSON.stringify(error)).not.toContain('socket detail fixture')
  })

  it.each([
    ['a line break in a header', 'https://api.example.test/', { headers: { authorization: 'Bearer hidden-fixture\nX' } }],
    ['a password in the address', 'http://user:hidden-fixture@api.example.test/', {}],
    ['an address without a scheme', 'api.example.test/v1?key=hidden-fixture', {}],
  ])('says that a request can not be sent, for good and without quoting it: %s', async (_name, url, init) => {
    // The runtime's own fetch: it refuses these before it opens a connection.
    const error = await failure(outboundFetch(url, init))
    expect(error).toMatchObject({ code: 'invalid_request', retryable: false, message: 'outbound request is invalid' })
    expect((error as Error).cause).toBeUndefined()
    expect(inspect(error)).not.toContain('hidden-fixture')
    expect(isOutboundFetchError(error)).toBe(true)
  })

  it('a Request whose body was sent before the network failed is a network error', async () => {
    const request = new Request('https://api.example.test/', { method: 'POST', body: 'sent' })
    const error = await failure(outboundFetch(request, {}, { fetch: async (input) => { await (input as Request).text(); throw new TypeError('socket fixture') } }))
    expect(error).toMatchObject({ code: 'network', retryable: true })
  })

  it('leaves the judgment to the transport: what it sends is not refused beforehand', async () => {
    const response = await outboundFetch('/relative', {}, { fetch: async () => new Response('fine') })
    expect(await response.text()).toBe('fine')
  })

  it('maps the deadline to a retryable deadline error', async () => {
    const transport: typeof fetch = (_input, init) => new Promise((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true })
    })
    expect(await failure(outboundFetch('https://api.example.test/', {}, { fetch: transport, timeoutMs: 20 })))
      .toMatchObject({ code: 'deadline', retryable: true })
  })

  it('maps the caller\'s cancellation to canceled, and does not send when already canceled', async () => {
    const controller = new AbortController()
    const transport = vi.fn<typeof fetch>((_input, init) => new Promise((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true })
      controller.abort()
    }))
    expect(await failure(outboundFetch('https://api.example.test/', {}, { fetch: transport, signal: controller.signal, timeoutMs: 10_000 })))
      .toMatchObject({ code: 'canceled', retryable: false })
    const idle = vi.fn<typeof fetch>()
    expect(await failure(outboundFetch('https://api.example.test/', {}, { fetch: idle, signal: controller.signal })))
      .toMatchObject({ code: 'canceled' })
    expect(idle).not.toHaveBeenCalled()
  })

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('refuses a timeoutMs of %s before sending', async timeoutMs => {
    const transport = vi.fn<typeof fetch>()
    await expect(outboundFetch('https://api.example.test/', {}, { fetch: transport, timeoutMs })).rejects.toBeInstanceOf(RangeError)
    expect(transport).not.toHaveBeenCalled()
  })

  it('isOutboundFetchError accepts a copy from another bundle and rejects look-alikes', () => {
    expect(isOutboundFetchError(new OutboundFetchError('network'))).toBe(true)
    expect(isOutboundFetchError({ name: 'OutboundFetchError', code: 'redirect' })).toBe(true)
    expect(isOutboundFetchError({ name: 'OutboundFetchError', code: 'other' })).toBe(false)
    expect(isOutboundFetchError(new Error('outbound request failed'))).toBe(false)
    expect(isOutboundFetchError(null)).toBe(false)
  })
})

describe('bounded body reads (Node)', () => {
  const stream = (...parts: string[]) => new ReadableStream<Uint8Array>({
    start(controller) { for (const part of parts) controller.enqueue(new TextEncoder().encode(part)); controller.close() },
  })

  it('reads the whole body as bytes and as strict UTF-8 text', async () => {
    expect(Array.from(await readBoundedBytes(new Response(stream('ab', 'c'))))).toEqual([97, 98, 99])
    expect(await readBoundedText(new Response(stream('שלום ', 'world')))).toBe('שלום world')
    expect((await readBoundedBytes(new Response(null, { status: 204 }))).byteLength).toBe(0)
  })

  it('says that a body is no UTF-8 text, which no second try changes', async () => {
    const error = await failure(readBoundedText(new Response(new Uint8Array([0xff, 0xfe]))))
    expect(error).toBeInstanceOf(OutboundFetchError)
    expect(error).toMatchObject({ code: 'invalid_text', retryable: false, message: 'outbound response is not UTF-8 text' })
    expect(isOutboundFetchError({ name: 'OutboundFetchError', code: 'invalid_text' })).toBe(true)
  })

  it.each([['bytes', readBoundedBytes], ['text', readBoundedText]] as const)('a body that breaks off is a network error, with the stream\'s own error as the cause: %s', async (_name, read) => {
    const thrown = new TypeError('terminated')
    let first = true
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { if (first) controller.enqueue(new Uint8Array([97])); else controller.error(thrown); first = false },
    })
    const error = await failure(read(new Response(body)))
    expect(error).toMatchObject({ code: 'network', retryable: true, message: 'outbound request failed' })
    expect((error as Error).cause).toBe(thrown)
  })

  it('defaults the cap to 16 MiB', () => {
    expect(OUTBOUND_MAX_BYTES).toBe(16 * 1024 * 1024)
  })

  it('refuses a declared length over the cap without reading, and cancels the body', async () => {
    const cancel = vi.fn(async () => undefined)
    const body = new ReadableStream({ cancel })
    const error = await failure(readBoundedBytes(new Response(body, { headers: { 'content-length': '11' } }), { maxBytes: 10 }))
    expect(error).toMatchObject({ code: 'too_large', retryable: false })
    expect(cancel).toHaveBeenCalled()
  })

  it('refuses a streamed body that passes the cap, and cancels it', async () => {
    const cancel = vi.fn(async () => undefined)
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(4)) },
      cancel,
    })
    expect(await failure(readBoundedBytes(new Response(body), { maxBytes: 10 }))).toMatchObject({ code: 'too_large' })
    expect(cancel).toHaveBeenCalled()
  })

  it('reads exactly the cap', async () => {
    expect((await readBoundedBytes(new Response(stream('0123456789')), { maxBytes: 10 })).byteLength).toBe(10)
  })

  it('stops a read when its signal aborts', async () => {
    const controller = new AbortController()
    const body = new ReadableStream<Uint8Array>({
      pull(stream) { stream.enqueue(new Uint8Array(1)); controller.abort() },
    })
    expect(await failure(readBoundedBytes(new Response(body), { signal: controller.signal }))).toMatchObject({ code: 'canceled' })
  })

  it.each([-1, 1.5, Number.NaN])('refuses a maxBytes of %s', async maxBytes => {
    await expect(readBoundedBytes(new Response('x'), { maxBytes })).rejects.toBeInstanceOf(RangeError)
  })
})

describe('deadlines over a real HTTP server (Node): the request deadline ends at the response, the body read has its own', () => {
  // Answers 200 and its headers at once, then the rest of the body after LATE_MS; REQUEST_MS sits between the two with room
  // for a loaded machine's connect.
  const LATE_MS = 1_500
  const REQUEST_MS = 700
  let server: Server
  let origin: string
  beforeAll(async () => {
    server = createServer((request, response) => {
      response.writeHead(200, { 'content-type': 'text/plain' })
      response.write('first ')
      if (request.url === '/cut') { setTimeout(() => response.destroy(), 100); return }
      setTimeout(() => response.end('last'), LATE_MS)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    // Warm the connection pool, so the first test's request deadline measures the answer, not the first connect.
    await (await fetch(origin + '/warm')).text()
  })
  afterAll(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) })

  it('a request deadline shorter than the late body never cuts the body off', { timeout: 10_000 }, async () => {
    const response = await outboundFetch(origin + '/late', {}, { timeoutMs: REQUEST_MS })
    expect(response.status).toBe(200)
    expect(await readBoundedText(response)).toBe('first last')
  })

  it('the body read\'s own deadline cancels a late body with a deadline error', async () => {
    const response = await outboundFetch(origin + '/late', {}, { timeoutMs: 5_000 })
    expect(await failure(readBoundedText(response, { timeoutMs: 50 }))).toMatchObject({ code: 'deadline', retryable: true })
  })

  it.each([undefined, 5_000])('one signal for the request and the read cancels a late body, with a read deadline of %s', async (timeoutMs) => {
    const controller = new AbortController()
    const response = await outboundFetch(origin + '/late', {}, { signal: controller.signal })
    const reading = failure(readBoundedBytes(response, { signal: controller.signal, ...(timeoutMs ? { timeoutMs } : {}) }))
    setTimeout(() => controller.abort(), 50)
    expect(await reading).toMatchObject({ name: 'OutboundFetchError', code: 'canceled', retryable: false })
  })

  it.each([
    ['an abort', undefined],
    ['an abort with a reason of its own', new TypeError('changed my mind')],
    ['an abort with another failure as its reason', new OutboundFetchError('network')],
  ])('the signal of the request cancels a late body although the read was given none: %s', async (_name, reason) => {
    const controller = new AbortController()
    const response = await outboundFetch(origin + '/late', {}, { signal: controller.signal, timeoutMs: 5_000 })
    const reading = failure(readBoundedText(response))
    setTimeout(() => controller.abort(reason), 50)
    expect(await reading).toMatchObject({ name: 'OutboundFetchError', code: 'canceled', retryable: false })
  })

  it('an abort of a plain fetch cancels the read of its body too', async () => {
    const controller = new AbortController()
    const response = await fetch(origin + '/late', { signal: controller.signal })
    const reading = failure(readBoundedBytes(response))
    setTimeout(() => controller.abort(), 50)
    expect(await reading).toMatchObject({ name: 'OutboundFetchError', code: 'canceled', retryable: false })
  })

  it('a connection that the server cuts in the middle of the body is a network error', async () => {
    const response = await outboundFetch(origin + '/cut', {}, { signal: new AbortController().signal, timeoutMs: 5_000 })
    expect(await failure(readBoundedText(response))).toMatchObject({ name: 'OutboundFetchError', code: 'network', retryable: true })
  })

  it('a body read deadline longer than the late body reads it all', { timeout: 10_000 }, async () => {
    const response = await outboundFetch(origin + '/late', {}, { timeoutMs: 5_000 })
    expect(await readBoundedText(response, { timeoutMs: 5_000 })).toBe('first last')
  })
})

describe('deadline values', () => {
  it('accepts a fractional timeoutMs (1.5), rounded up to a whole millisecond, for the request and the body read', async () => {
    const transport = vi.fn<typeof fetch>(async () => new Response('fine'))
    const response = await outboundFetch('https://api.example.test/', {}, { fetch: transport, timeoutMs: 1.5 })
    expect(await readBoundedText(response, { timeoutMs: 1_000.5 })).toBe('fine')
    const hung: typeof fetch = (_input, init) => new Promise((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true })
    })
    expect(await failure(outboundFetch('https://api.example.test/', {}, { fetch: hung, timeoutMs: 1.5 }))).toMatchObject({ code: 'deadline' })
  })

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('refuses a body read timeoutMs of %s', async timeoutMs => {
    await expect(readBoundedBytes(new Response('x'), { timeoutMs })).rejects.toBeInstanceOf(RangeError)
  })

  it('a body whose source ignores cancel still ends at the read deadline', async () => {
    const body = new ReadableStream<Uint8Array>({ pull: () => new Promise<void>(() => undefined) })
    expect(await failure(readBoundedBytes(new Response(body), { timeoutMs: 30 }))).toMatchObject({ code: 'deadline' })
  })

  it('remainingMs gives what is left of a budget, at least 1 ms', () => {
    expect(remainingMs(1_000, 15_000, 4_000)).toBe(12_000)
    expect(remainingMs(1_000, 15_000, 20_000)).toBe(1)
    expect(remainingMs(1_000, 1.5, 1_000)).toBe(2)
  })
})

describe('a transport that ignores its abort signal (review round 3, A)', () => {
  // Answers after 400 ms whatever its signal says.
  const deaf = (cancel = vi.fn(async () => undefined)) => {
    const transport = vi.fn<typeof fetch>(() => new Promise(resolve => setTimeout(() => resolve(new Response(new ReadableStream({ cancel }))), 400)))
    return { transport, cancel }
  }

  it('the request still ends at its deadline with the typed error, and the late response\'s body is cancelled', async () => {
    const { transport, cancel } = deaf()
    const started = Date.now()
    const error = await failure(outboundFetch('https://api.example.test/', {}, { fetch: transport, timeoutMs: 50 }))
    expect(Date.now() - started).toBeLessThan(350)
    expect(error).toBeInstanceOf(OutboundFetchError)
    expect(error).toMatchObject({ code: 'deadline', retryable: true })
    await new Promise(resolve => setTimeout(resolve, 450))
    expect(cancel).toHaveBeenCalled()
  })

  it('the caller\'s abort ends the request at once with canceled', async () => {
    const { transport } = deaf()
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 30)
    const started = Date.now()
    expect(await failure(outboundFetch('https://api.example.test/', {}, { fetch: transport, signal: controller.signal }))).toMatchObject({ code: 'canceled' })
    expect(Date.now() - started).toBeLessThan(350)
  })

  it('a transport that throws synchronously is a network error', async () => {
    const transport = (() => { throw new TypeError('sync fixture') }) as unknown as typeof fetch
    expect(await failure(outboundFetch('https://api.example.test/', {}, { fetch: transport, timeoutMs: 1_000 }))).toMatchObject({ code: 'network' })
  })

  it('a body whose source ignores cancel ends at the caller\'s abort with canceled', async () => {
    const controller = new AbortController()
    const body = new ReadableStream<Uint8Array>({ pull: () => new Promise<void>(() => undefined) })
    setTimeout(() => controller.abort(), 30)
    expect(await failure(readBoundedBytes(new Response(body), { signal: controller.signal }))).toMatchObject({ code: 'canceled' })
  })

  it.each(['the request', 'the read'])('with a signal for the request and another for the read, the one of %s ends the read', async (which) => {
    const request = new AbortController()
    const read = new AbortController()
    const body = new ReadableStream<Uint8Array>({ pull: () => new Promise<void>(() => undefined) })
    const response = await outboundFetch('https://api.example.test/', {}, { fetch: async () => new Response(body), signal: request.signal })
    setTimeout(() => (which === 'the request' ? request : read).abort(), 30)
    expect(await failure(readBoundedBytes(response, { signal: read.signal }))).toMatchObject({ code: 'canceled' })
  })
})

describe('timeoutMs above 2^31 - 1 ms (review round 3, B): refused, never clamped to an instant timeout', () => {
  it('OUTBOUND_MAX_TIMEOUT_MS is 2^31 - 1', () => {
    expect(OUTBOUND_MAX_TIMEOUT_MS).toBe(2 ** 31 - 1)
  })

  it.each([2 ** 31, 2 ** 31 - 0.5, 30 * 24 * 3_600_000, Number.MAX_SAFE_INTEGER])('refuses a request timeoutMs of %s before sending', async timeoutMs => {
    const transport = vi.fn<typeof fetch>()
    await expect(outboundFetch('https://api.example.test/', {}, { fetch: transport, timeoutMs })).rejects.toBeInstanceOf(RangeError)
    expect(transport).not.toHaveBeenCalled()
  })

  it.each([2 ** 31, 30 * 24 * 3_600_000])('refuses a body read timeoutMs of %s', async timeoutMs => {
    await expect(readBoundedBytes(new Response('x'), { timeoutMs })).rejects.toBeInstanceOf(RangeError)
  })

  it('accepts exactly 2^31 - 1 ms, and it does not fire at once', async () => {
    const transport = vi.fn<typeof fetch>(() => new Promise(resolve => setTimeout(() => resolve(new Response('slow but fine')), 50)))
    const response = await outboundFetch('https://api.example.test/', {}, { fetch: transport, timeoutMs: OUTBOUND_MAX_TIMEOUT_MS })
    expect(await readBoundedText(response, { timeoutMs: OUTBOUND_MAX_TIMEOUT_MS })).toBe('slow but fine')
  })

  it('remainingMs never exceeds the maximum', () => {
    expect(remainingMs(0, 2 ** 40, 0)).toBe(OUTBOUND_MAX_TIMEOUT_MS)
  })
})
