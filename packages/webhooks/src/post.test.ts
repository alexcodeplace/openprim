import { NotPublicError } from '@openprim/util/public-address'
import { describe, expect, it, vi } from 'vitest'
import { post } from './post.js'

const to = (fetch: typeof globalThis.fetch, { url = 'https://hooks.example.com/in', timeoutMs = 5_000 } = {}) => post(url, { 'x-one': '1' }, '{}', { fetch, timeoutMs })
const says = (body: BodyInit | null, init?: ResponseInit) => to(async () => new Response(body, init))
const stream = (start: (controller: ReadableStreamDefaultController<Uint8Array>) => void, cancel?: () => void) => new ReadableStream<Uint8Array>({ start, cancel })
const bytes = (text: string) => new TextEncoder().encode(text)

describe('post', () => {
  it('sends the body and the headers as they are', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response('thanks'))
    expect(await to(fetch)).toEqual({ ok: true, status: 200, answer: 'thanks' })
    const [url, init] = fetch.mock.calls[0]!
    expect(String(url)).toBe('https://hooks.example.com/in')
    expect(init).toMatchObject({ method: 'POST', body: '{}', headers: { 'x-one': '1' }, redirect: 'manual' })
  })

  it('takes every 2xx as success, and nothing else', async () => {
    for (const status of [200, 201, 202, 204, 299]) expect(await says(null, { status })).toEqual({ ok: true, status, answer: '' })
    for (const status of [400, 401, 404, 410, 429, 500, 503]) expect(await says('no', { status })).toEqual({ ok: false, status, answer: 'no' })
  })

  it('never follows a redirect, also not to a private address', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response('moved', { status: 302, headers: { location: 'http://127.0.0.1/admin' } }))
    expect(await to(fetch)).toEqual({ ok: false, status: 302, answer: '' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('asks nobody when the address is not public', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    for (const url of ['http://hooks.example.com/', 'https://127.0.0.1/', 'https://db.internal/', 'https://hooks.example.com:8443/', 'nonsense']) {
      expect(await to(fetch, { url })).toEqual({ ok: false, status: null, answer: 'not-public' })
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  it('says why there was no answer, and never which address a name leads to', async () => {
    expect(await to(async () => { throw new NotPublicError('hooks.example.com') })).toEqual({ ok: false, status: null, answer: 'not-public' })
    expect(await to(async () => { throw new Error('connect ECONNREFUSED 10.0.0.8:443') })).toEqual({ ok: false, status: null, answer: 'unreachable' })
    expect(await to(() => new Promise(() => undefined), { timeoutMs: 20 })).toEqual({ ok: false, status: null, answer: 'timeout' })
  })

  it('keeps the start of the answer, without control characters', async () => {
    expect((await says(' a\u0000b\r\n\u001b[31mc\t')).answer).toBe('a b [31mc')
    expect((await says('😀'.repeat(400))).answer).toBe('😀'.repeat(400))
    expect((await says('x'.repeat(100_000))).answer).toBe('x'.repeat(500))
  })

  it('stops reading an answer that has no end', async () => {
    const cancel = vi.fn()
    let sent = 0
    const endless = new ReadableStream<Uint8Array>({ pull(controller) { sent += 1; controller.enqueue(bytes('x'.repeat(1024))) }, cancel })
    expect(await says(endless)).toMatchObject({ ok: true, answer: 'x'.repeat(500) })
    expect(cancel).toHaveBeenCalled()
    expect(sent).toBeLessThan(6)
  })

  it('goes by the status when the answer stalls or breaks off', async () => {
    const startedAt = Date.now()
    expect(await to(async () => new Response(stream((controller) => { controller.enqueue(bytes('so far')) })), { timeoutMs: 50 })).toEqual({ ok: true, status: 200, answer: 'so far' })
    expect(Date.now() - startedAt).toBeLessThan(2_000)
    expect(await says(stream((controller) => { controller.error(new Error('reset')) }))).toEqual({ ok: true, status: 200, answer: '' })
  })
})
