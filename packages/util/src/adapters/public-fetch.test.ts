import http, { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createServer as createTcpServer, type AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { lookup, isPublicIp } = vi.hoisted(() => ({ lookup: vi.fn(), isPublicIp: vi.fn() }))
vi.mock('node:dns', async (original) => ({ ...await original<typeof import('node:dns')>(), lookup }))
// The server of these tests stands on this machine, which counts as public only where a test says so.
vi.mock('../public-address.js', async (original) => ({ ...await original<typeof import('../public-address.js')>(), isPublicIp }))
const real = await vi.importActual<typeof import('../public-address.js')>('../public-address.js')
const { publicFetch } = await import('./public-fetch.js')
const { outboundFetch } = await import('../outbound-fetch.js')

type Done = (error: Error | null, found?: { address: string; family: number }[]) => void
const answering = (...addresses: string[]) => (_host: string, _options: unknown, done: Done) => {
  done(null, addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })))
}
const leadsTo = (...addresses: string[]) => { lookup.mockImplementation(answering(...addresses)) }
const failure = (promise: Promise<unknown>): Promise<unknown> => promise.then(() => 'resolved', (error: unknown) => error)

interface Asked { method: string | undefined; url: string | undefined; headers: IncomingMessage['headers']; body: string }
let server: Server
let asked: Asked[]
let answer: (response: ServerResponse) => void
const at = (path = '/', host = 'hooks.example.com') => `http://${host}:${(server.address() as AddressInfo).port}${path}`

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = ''
    request.setEncoding('utf8').on('data', (chunk: string) => { body += chunk }).on('end', () => {
      asked.push({ method: request.method, url: request.url, headers: request.headers, body })
      answer(response)
    })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
})
afterAll(() => { server.closeAllConnections(); server.close() })
beforeEach(() => {
  asked = []
  answer = (response) => { response.end('fine') }
  lookup.mockReset()
  isPublicIp.mockReset().mockImplementation(real.isPublicIp)
})

describe('where publicFetch connects', () => {
  it.each([['127.0.0.1'], ['10.0.0.8'], ['::1'], ['93.184.215.14', '10.0.0.8'], ['10.0.0.8', '93.184.215.14'], []])('refuses a name that leads to %s %s', async (...addresses) => {
    leadsTo(...addresses)
    const error = await failure(publicFetch(at('/secret')))
    expect(error).toMatchObject({ name: 'NotPublicError', host: 'hooks.example.com' })
    // Whoever typed the name does not learn what stands in the network.
    for (const address of addresses) expect(String(error) + JSON.stringify(error)).not.toContain(address)
    expect(asked).toEqual([])
  })

  it.each(['127.0.0.1', '[::1]', '0x7f.1', 'localhost', 'db.internal', '169.254.169.254'])('refuses %s without looking anything up', async (host) => {
    leadsTo('127.0.0.1')
    expect(await failure(publicFetch(at('/', host)))).toMatchObject({ name: 'NotPublicError' })
    expect(lookup).not.toHaveBeenCalled()
    expect(asked).toEqual([])
  })

  it('looks a name up once, and connects to the address that it has checked', async () => {
    isPublicIp.mockReturnValue(true)
    lookup.mockImplementationOnce(answering('127.0.0.1')).mockImplementation(answering('127.0.0.2'))
    expect(await (await publicFetch(at())).text()).toBe('fine')
    expect(lookup).toHaveBeenCalledTimes(1)
    expect(isPublicIp.mock.calls).toEqual([['127.0.0.1']])
    expect(asked[0]!.headers.host).toBe(at().slice('http://'.length, -1))
  })

  it('passes on that a name does not exist', async () => {
    lookup.mockImplementation((_host: string, _options: unknown, done: Done) => { done(Object.assign(new Error('no such name'), { code: 'ENOTFOUND' })) })
    expect(await failure(publicFetch(at()))).toMatchObject({ code: 'ENOTFOUND' })
  })

  it('returns a redirect as it is, and asks nobody else', async () => {
    isPublicIp.mockReturnValue(true)
    leadsTo('127.0.0.1')
    answer = (response) => { response.writeHead(302, { location: at('/private') }).end() }
    const response = await publicFetch(at('/start'), { redirect: 'follow' })
    expect([response.status, response.headers.get('location')]).toEqual([302, at('/private')])
    expect(asked.map(({ url }) => url)).toEqual(['/start'])
  })

  it('works inside outboundFetch, which keeps the reason', async () => {
    leadsTo('10.0.0.8')
    expect(await failure(outboundFetch(at(), { method: 'POST', body: '{}' }, { fetch: publicFetch, timeoutMs: 5_000 })))
      .toMatchObject({ code: 'network', cause: { name: 'NotPublicError', host: 'hooks.example.com' } })
    isPublicIp.mockReturnValue(true)
    leadsTo('127.0.0.1')
    answer = (response) => { response.writeHead(307, { location: 'http://127.0.0.1/' }).end() }
    expect(await failure(outboundFetch(at(), {}, { fetch: publicFetch }))).toMatchObject({ code: 'redirect', status: 307 })
  })
})

describe('publicFetch is a fetch', () => {
  beforeEach(() => {
    isPublicIp.mockReturnValue(true)
    leadsTo('127.0.0.1')
  })

  it('takes a text, a URL and a Request', async () => {
    await publicFetch(at('/text?a=1#part'))
    await publicFetch(new URL(at('/url')), { headers: { 'x-from': 'url' } })
    await publicFetch(new Request(at('/request'), { method: 'PUT', headers: { 'x-from': 'request' }, body: 'é' }))
    await publicFetch(new Request(at('/both'), { method: 'PUT', body: 'old' }), { method: 'PATCH', body: 'new' })
    expect(asked.map(({ method, url, body, headers }) => [method, url, body, headers['x-from']])).toEqual([
      ['GET', '/text?a=1', '', undefined], ['GET', '/url', '', 'url'], ['PUT', '/request', 'é', 'request'], ['PATCH', '/both', 'new', undefined],
    ])
  })

  it('sends every kind of body, with its type and its length', async () => {
    const form = new FormData()
    form.set('name', 'é')
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { for (const part of ['one ', 'two']) controller.enqueue(new TextEncoder().encode(part)); controller.close() },
    })
    const bodies: [BodyInit, RegExp | undefined, RegExp][] = [
      ['{"name":"é"}', /^text\/plain/, /^{"name":"é"}$/],
      [new URLSearchParams({ a: 'b c' }), /^application\/x-www-form-urlencoded/, /^a=b\+c$/],
      [new Blob(['blob'], { type: 'image/png' }), /^image\/png$/, /^blob$/],
      [new TextEncoder().encode('bytes'), undefined, /^bytes$/],
      [form, /^multipart\/form-data; boundary=/, /name="name"\r\n\r\né\r\n/],
      [stream, undefined, /^one two$/],
    ]
    for (const [body, type, text] of bodies) {
      await publicFetch(at(), { method: 'POST', body })
      const { headers, body: sent } = asked.at(-1)!
      expect(sent).toMatch(text)
      if (type) expect(headers['content-type']).toMatch(type)
      else expect(headers['content-type']).toBeUndefined()
      expect(headers['content-length']).toBe(String(new TextEncoder().encode(sent).length))
      expect(headers['transfer-encoding']).toBeUndefined()
    }
  })

  it('says itself how long a body is, for every method', async () => {
    await publicFetch(at(), { method: 'DELETE', body: 'why', headers: { 'content-length': '99', 'transfer-encoding': 'chunked' } })
    await publicFetch(at(), { headers: { 'content-length': '99' } })
    expect(asked.map(({ method, body }) => [method, body])).toEqual([['DELETE', 'why'], ['GET', '']])
    expect(asked[0]!.headers).toMatchObject({ 'content-length': '3' })
  })

  it('keeps the status and every header of the answer', async () => {
    answer = (response) => { response.writeHead(418, 'Short and stout', { 'set-cookie': ['a=1; Path=/', 'b=2'], 'x-one': '1' }).end('tea') }
    const response = await publicFetch(at())
    expect([response.status, response.statusText, response.ok, await response.text()]).toEqual([418, 'Short and stout', false, 'tea'])
    expect(response.headers.getSetCookie()).toEqual(['a=1; Path=/', 'b=2'])
    expect(response.headers.get('x-one')).toBe('1')
  })

  it('takes every status without falling over', async () => {
    for (const status of [204, 205, 304]) {
      answer = (response) => { response.writeHead(status).end() }
      expect(await publicFetch(at())).toMatchObject({ status, body: null })
    }
    answer = (response) => { response.writeHead(999).end('what') }
    expect(await failure(publicFetch(at()))).toBeInstanceOf(Error)
  })

  it.each([101, 204, 205, 304])('lets go of the connection after a %i, whatever the server still sends', async (status) => {
    let closed!: () => void
    const isClosed = new Promise<void>((resolve) => { closed = resolve })
    const endless = createTcpServer((socket) => {
      let more: ReturnType<typeof setInterval> | undefined
      socket.on('error', () => undefined).on('close', () => { clearInterval(more); closed() }).once('data', () => {
        socket.write(`HTTP/1.1 ${status} X\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n`)
        more = setInterval(() => { socket.write('x'.repeat(1000)) }, 5)
      })
    })
    await new Promise<void>((resolve) => { endless.listen(0, '127.0.0.1', resolve) })
    try {
      const response = publicFetch(`http://hooks.example.com:${(endless.address() as AddressInfo).port}/`)
      if (status === 101) expect(await failure(response)).toBeInstanceOf(Error)
      else expect(await response).toMatchObject({ status, body: null })
      await isClosed
    } finally {
      endless.close()
    }
  })

  it('uses no agent of the app, which could lead through a proxy', async () => {
    const made = vi.fn()
    class AppAgent extends http.Agent {
      constructor() { super(); made() }
    }
    const before = http.globalAgent
    http.globalAgent = new AppAgent()
    made.mockClear()
    try {
      expect(await (await publicFetch(at())).text()).toBe('fine')
      expect(made).not.toHaveBeenCalled()
    } finally {
      http.globalAgent = before
    }
  })

  it('refuses what is no address of the web', async () => {
    for (const address of ['/relative', 'http://user:pw@example.com/', 'ftp://example.com/', 'data:text/plain,x']) {
      expect(await failure(publicFetch(address)), address).toBeInstanceOf(Error)
    }
    expect(asked).toEqual([])
  })

  it('stops with the reason of the signal: before, while it waits, and while the answer arrives', async () => {
    const reason = new Error('enough')
    expect(await failure(publicFetch(at(), { signal: AbortSignal.abort(reason) }))).toBe(reason)
    expect(asked).toEqual([])

    const waiting = new AbortController()
    answer = () => { waiting.abort(reason) }
    expect(await failure(publicFetch(at(), { signal: waiting.signal }))).toBe(reason)
    const inRequest = new AbortController()
    answer = () => { inRequest.abort(reason) }
    expect(await failure(publicFetch(new Request(at(), { signal: inRequest.signal })))).toBe(reason)

    const arriving = new AbortController()
    answer = (response) => { response.write('first ') }
    const response = await publicFetch(at(), { signal: arriving.signal })
    const reading = failure(response.text())
    arriving.abort(reason)
    expect(await reading).toBe(reason)

    const sending = new AbortController()
    const stalled = failure(publicFetch(at(), { method: 'POST', body: new ReadableStream({}), signal: sending.signal }))
    sending.abort(reason)
    expect(await stalled).toBe(reason)
  })
})
