import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { askJson, httpCalls, isHttpError } from './calls/browser.js'
import { date, flag, handleCalls, listOf, maybe, number, object, oneOf, openRead, orNull, read, shape, text, write, type CallOptions } from './calls.js'

const SITE = 'https://app.example.com'
const ann = { userId: 'ann', capabilities: ['notes.write'] }
const run = vi.fn((input: unknown, actor: unknown) => ({ input, actor }))
const everything = {
  text, number, flag, date, object, kind: oneOf('a', 'b'), ids: listOf(text), parent: orNull(text), left: maybe(text),
  inner: shape({ id: text }),
}
const calls = {
  note: read({ id: text }, run),
  list: openRead({}, (_input, actor) => ({ items: [], for: actor?.userId ?? null })),
  save: write(everything, run),
  remove: write({ id: text }, () => undefined),
  broken: read({}, () => { throw new Error('the table is on fire') }),
}
const full = {
  text: 'a', number: 1, flag: true, date: '2026-12-24T10:00:00.000Z', object: { any: [1] }, kind: 'b', ids: ['x'], parent: null, inner: { id: 'i', more: 1 }, other: 'x',
}

let actor: CallOptions['actor'], report: Mock<(error: unknown) => void>
beforeEach(() => { actor = () => ann; report = vi.fn(); run.mockClear() })
const options = (): CallOptions => ({ origin: SITE, actor: (answer) => actor(answer), report, texts: { INVALID_SESSION: 'Bitte anmelden.', 'INVALID_INPUT.id': 'Which one?' } })
const ask = (method: string, query: string, { body, headers = { origin: SITE } }: { body?: string; headers?: Record<string, string> } = {}) =>
  handleCalls(new Request(`${SITE}/api/notes?${query}`, { method, headers, body }), options(), calls, { maxBytes: 2_000 })
const errorOf = async (response: Response) => [response.status, ((await response.json()) as { error: { code: string } }).error.code]

describe('handleCalls', () => {
  it('checks every value, and gives the function what it names', async () => {
    const response = await ask('POST', 'call=save', { body: JSON.stringify(full) })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    const { other: _other, ...named } = full
    expect(run).toHaveBeenCalledWith({ ...named, date: new Date(full.date), inner: { id: 'i' } }, ann)
    for (const [name, value] of Object.entries({
      text: 1, number: '1', flag: 'true', date: 'soon', object: [], kind: 'c', ids: 'x', parent: undefined, left: null, inner: null,
    })) {
      const refused = await ask('POST', 'call=save', { body: JSON.stringify({ ...full, [name]: value }) })
      expect(await refused.json(), name).toMatchObject({ error: { code: 'INVALID_INPUT', fields: [{ field: name }] } })
      expect(refused.status).toBe(422)
    }
    for (const late of ['+010000-01-01T00:00:00.000Z', '0000-01-01T00:00:00.000Z']) expect(await errorOf(await ask('POST', 'call=save', { body: JSON.stringify({ ...full, date: late }) })), late).toEqual([422, 'INVALID_INPUT'])
    expect(await errorOf(await ask('POST', 'call=save', { body: JSON.stringify(full).replace('"number":1', '"number":1e999') }))).toEqual([422, 'INVALID_INPUT'])
    expect((await (await ask('POST', 'call=save', { body: JSON.stringify({ ...full, inner: {} }) })).json() as { error: { fields: unknown } }).error.fields).toMatchObject([{ field: 'inner.id' }])
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('refuses a change from another website, and one by GET', async () => {
    const body = JSON.stringify(full)
    for (const headers of [{ origin: 'https://evil.example' }, {}] as Record<string, string>[]) expect(await errorOf(await ask('POST', 'call=save', { body, headers }))).toEqual([403, 'WRONG_ORIGIN'])
    expect(await errorOf(await ask('GET', `call=save&input=${encodeURIComponent(body)}`))).toEqual([404, 'NOT_OFFERED'])
    expect(run).not.toHaveBeenCalled()
  })

  it('knows only its own calls and methods', async () => {
    for (const query of ['', 'call=nothing', 'call=toString', 'call=__proto__']) expect(await errorOf(await ask('GET', query))).toEqual([404, 'NOT_OFFERED'])
    const put = await ask('PUT', 'call=save', { body: '{}' })
    expect(put.headers.get('allow')).toBe('GET, POST')
    expect(await errorOf(put)).toEqual([405, 'METHOD_NOT_ALLOWED'])
  })

  it('wants to know who it is before it reads anything', async () => {
    for (const nobody of [null, { userId: '', capabilities: [] }]) {
      actor = () => nobody
      expect(await errorOf(await ask('POST', 'call=save', { body: 'not JSON' }))).toEqual([401, 'INVALID_SESSION'])
      expect(await (await ask('GET', 'call=list')).json()).toEqual({ list: { items: [], for: null } })
    }
  })

  it('refuses a body that is too big, not JSON or has text that no database keeps', async () => {
    expect(await errorOf(await ask('POST', 'call=remove', { body: JSON.stringify({ id: 'x'.repeat(3_000) }) }))).toEqual([413, 'TOO_BIG'])
    for (const body of ['{', '', '{"id":"\\u0000"}', '{"id":"\\ud800"}', '{"\\u0000":1,"id":"x"}']) expect(await errorOf(await ask('POST', 'call=remove', { body })), body).toEqual([400, 'INVALID_REQUEST'])
    for (const body of ['null', '[]', '"x"']) expect(await errorOf(await ask('POST', 'call=remove', { body })), body).toEqual([422, 'INVALID_INPUT'])
  })

  it('keeps what broke inside, and passes on a renewed session with every answer', async () => {
    actor = (answer) => { answer.append('set-cookie', 'session=new'); return ann }
    const broken = await ask('GET', 'call=broken')
    expect(await broken.text()).not.toContain('fire')
    expect([broken.status, broken.headers.get('set-cookie')]).toEqual([500, 'session=new'])
    expect(report).toHaveBeenCalledOnce()
    expect((await ask('GET', 'call=list')).headers.get('set-cookie')).toBe('session=new')
  })

  describe('with an API key', () => {
    const program = { userId: 'key:1', tenantId: 'acme', capabilities: ['notes.write'] }
    const key = vi.fn((given: string) => (given === 'good.key' ? program : null))
    const send = (headers: Record<string, string>, more: Partial<CallOptions> = { key }, call = 'save', method = 'POST') =>
      handleCalls(new Request(`${SITE}/api/notes?call=${call}`, { method, headers, ...(method === 'POST' ? { body: JSON.stringify(full) } : {}) }), { ...options(), ...more }, calls)
    beforeEach(() => { key.mockClear() })

    it('takes a change from anywhere, as the key and never as the person behind the cookies', async () => {
      const asked = vi.fn(() => ann)
      actor = asked
      for (const headers of [{}, { cookie: 'session=ann' }, { origin: 'https://evil.example', cookie: 'session=ann' }] as Record<string, string>[]) {
        expect((await send({ ...headers, authorization: 'Bearer good.key' })).status).toBe(200)
        expect(run).toHaveBeenLastCalledWith(expect.anything(), program)
      }
      expect(asked).not.toHaveBeenCalled()
    })

    it('refuses a key that does not work, also where nobody has to sign in, and does not fall back to the cookies', async () => {
      const headers = { authorization: 'Bearer wrong', cookie: 'session=ann', origin: SITE }
      expect(await errorOf(await send(headers))).toEqual([401, 'INVALID_KEY'])
      expect(await errorOf(await send(headers, { key }, 'list', 'GET'))).toEqual([401, 'INVALID_KEY'])
      expect(run).not.toHaveBeenCalled()
    })

    it('says that the key is missing to a program that forgot it, and to nobody with a cookie or a website', async () => {
      actor = () => null
      for (const authorization of [undefined, 'good.key', 'Basic YW5uOnB3', 'Bearer ']) {
        const headers: Record<string, string> = authorization === undefined ? {} : { authorization }
        expect(await errorOf(await send(headers)), authorization).toEqual([401, 'KEY_MISSING'])
        expect(await errorOf(await send(headers, { key }, 'note', 'GET')), authorization).toEqual([401, 'KEY_MISSING'])
      }
      // What is open to everybody stays open.
      expect((await send({}, { key }, 'list', 'GET')).status).toBe(200)
      for (const header of ['cookie', 'origin', 'sec-fetch-site', 'referer']) {
        expect(await errorOf(await send({ [header]: 'https://evil.example' })), header).toEqual([403, 'WRONG_ORIGIN'])
        expect(await errorOf(await send({ [header]: 'https://evil.example' }, { key }, 'note', 'GET')), header).toEqual([401, 'INVALID_SESSION'])
      }
      // An app that takes no keys.
      expect(await errorOf(await send({}, {}))).toEqual([403, 'WRONG_ORIGIN'])
      expect(await errorOf(await send({}, {}, 'note', 'GET'))).toEqual([401, 'INVALID_SESSION'])
      expect(run).not.toHaveBeenCalled()
    })

    it('refuses a change from another website as before when there is no such key in the request', async () => {
      const foreign = { origin: 'https://evil.example', cookie: 'session=ann' }
      for (const authorization of ['Basic YW5uOnB3', 'Bearer', 'Bearer ', 'Bearer a b', 'good.key', '']) {
        expect(await errorOf(await send({ ...foreign, authorization })), authorization).toEqual([403, 'WRONG_ORIGIN'])
      }
      expect(await errorOf(await send(foreign))).toEqual([403, 'WRONG_ORIGIN'])
      // An app that takes no keys.
      expect(await errorOf(await send({ ...foreign, authorization: 'Bearer good.key' }, {}))).toEqual([403, 'WRONG_ORIGIN'])
      expect(key).not.toHaveBeenCalled()
      expect(run).not.toHaveBeenCalled()
    })
  })

  it('needs the address of your site', async () => {
    for (const origin of ['', 'app.example.com', 'http://app.example.com', []]) {
      await expect(handleCalls(new Request(SITE), { ...options(), origin }, calls)).rejects.toBeInstanceOf(TypeError)
    }
  })
})

describe('httpCalls and handleCalls', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      const headers = new Headers(init.headers)
      expect(init.credentials).toBe('same-origin')
      if (init.method === 'POST') headers.set('origin', SITE)
      return handleCalls(new Request(new URL(url, SITE), { ...init, headers }), options(), calls)
    }))
  })
  afterEach(() => vi.unstubAllGlobals())
  const client = httpCalls('/api/notes?site=1', { dates: ['date'] })

  it('ask and answer, with dates as dates', async () => {
    const { input } = await client.write<{ input: typeof full }>('save', { ...full, date: new Date(full.date) })
    expect(input.date).toEqual(new Date(full.date))
    expect(await client.read('note', { id: 'ü & "ä"' })).toMatchObject({ input: { id: 'ü & "ä"' } })
    expect(await client.write('remove', { id: 'x' })).toBeNull()
    vi.stubGlobal('fetch', async () => new Response('{"note":{"date":"soon"}}'))
    expect(await client.read('note')).toEqual({ date: 'soon' })
  })

  it('tell people what the server said, and which input was wrong', async () => {
    const error: unknown = await client.read('note', { id: 1 }).catch((thrown: unknown) => thrown)
    expect(isHttpError(error)).toBe(true)
    expect(error).toMatchObject({ code: 'INVALID_INPUT', status: 422, message: 'Please check what you entered.', fields: [{ field: 'id', message: 'Which one?' }] })
    actor = () => null
    await expect(client.read('note', { id: 'x' })).rejects.toMatchObject({ code: 'INVALID_SESSION', message: 'Bitte anmelden.' })
  })

  it('cope with no answer, and take only one that is ours', async () => {
    vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch') })
    await expect(client.read('list')).rejects.toMatchObject({ code: 'NO_ANSWER', status: undefined, message: expect.stringContaining('connection') })
    await expect(httpCalls('/x', { noAnswer: 'Keine Antwort.' }).read('list')).rejects.toThrow('Keine Antwort.')
    const stop = new AbortController()
    stop.abort()
    await expect(askJson('/x', { signal: stop.signal })).rejects.toThrow('Failed to fetch')
    for (const [body, status] of [['<h1>Welcome</h1>', 200], ['null', 200], ['{}', 200], ['[]', 200], ['{"note":1}', 200], ['', 204], ['Bad gateway', 502], ['{"error":"no"}', 500]] as const) {
      vi.stubGlobal('fetch', async () => new Response(status === 204 ? null : body, { status }))
      await expect(client.write('remove', { id: 'x' }), `${status} ${body}`).rejects.toMatchObject({ code: 'NOT_OURS', status })
    }
  })
})
