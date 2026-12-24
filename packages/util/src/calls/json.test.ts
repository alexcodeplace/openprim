import { afterEach, describe, expect, it, vi } from 'vitest'
import { errorResponse } from '../errors.js'
import { HttpError, httpJson, isHttpError } from './browser.js'

const texts = { ORDER_VALIDATION: 'Please check the form.', 'ORDER_VALIDATION.email': 'Please enter your email.', INTERNAL: 'Please try again.' }
function answers(response: Response | Error) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => { if (response instanceof Error) throw response; return response })
  vi.stubGlobal('fetch', fetch)
  return fetch
}
const refused = async (promise: Promise<unknown>): Promise<HttpError> => {
  const error = await promise.then(() => null, (cause: unknown) => cause)
  if (!isHttpError(error)) throw new Error('expected an HttpError')
  return error
}
afterEach(() => vi.unstubAllGlobals())

describe('httpJson', () => {
  it('asks and reads JSON, with the session', async () => {
    const fetch = answers(Response.json({ items: [1] }))
    expect(await httpJson('/api/').get('/orders', { query: { status: 'open', page: 2, tag: ['a', 'b'], from: null, to: undefined } })).toEqual({ items: [1] })
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe('/api/orders?status=open&page=2&tag=a&tag=b')
    expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin' })
    expect(init).not.toHaveProperty('body')
  })

  it.each(['post', 'put', 'patch', 'delete'] as const)('sends JSON with %s', async (method) => {
    const fetch = answers(new Response(null, { status: 204 }))
    expect(await httpJson('/api')[method]('/orders/1', { qty: 2 })).toBeUndefined()
    const [url, init] = fetch.mock.calls[0]!
    expect([url, init?.method, init?.body]).toEqual(['/api/orders/1', method.toUpperCase(), '{"qty":2}'])
    expect(init?.headers).toEqual({ 'content-type': 'application/json' })
  })

  it('lets the browser describe a form with files', async () => {
    const fetch = answers(Response.json({}))
    const form = new FormData()
    await httpJson('/api').post('/media', form)
    const [, init] = fetch.mock.calls[0]!
    expect(init?.body).toBe(form)
    expect(init).not.toHaveProperty('headers')
  })

  it('checks the answer when you ask for it, and gives back dates by name', async () => {
    answers(Response.json({ at: '2026-01-02T00:00:00.000Z' }))
    const at = await httpJson('/api', { dates: ['at'] }).get('/order', { parse: (answer) => (answer as { at: Date }).at })
    expect(at.getUTCDate()).toBe(2)
  })

  it('throws what errorResponse sent, with the texts for visitors and the fields', async () => {
    answers(errorResponse({ publicError: { code: 'ORDER_VALIDATION', status: 422 }, field: 'email' }, texts))
    const error = await refused(httpJson('/api').post('/orders', {}))
    expect(error).toMatchObject({ message: 'Please check the form.', code: 'ORDER_VALIDATION', status: 422 })
    expect(error.fields).toEqual([{ field: 'email', code: 'ORDER_VALIDATION', message: 'Please enter your email.' }])
  })

  it('has a text of its own when no answer came', async () => {
    answers(new TypeError('Failed to fetch'))
    expect(await refused(httpJson('/api', { noAnswer: 'Are you online?' }).get('/'))).toMatchObject({ code: 'NO_ANSWER', message: 'Are you online?' })
  })

  it('says when something else has answered, and takes an empty answer', async () => {
    answers(new Response('<h1>Bad gateway</h1>', { status: 502 }))
    expect(await refused(httpJson('/api').get('/'))).toMatchObject({ code: 'NOT_OURS', status: 502 })
    answers(new Response('<h1>Sign in</h1>'))
    expect(await refused(httpJson('/api').get('/'))).toMatchObject({ code: 'NOT_OURS', status: 200 })
    answers(new Response(''))
    expect(await httpJson('/api').get('/')).toBeUndefined()
  })

  it('sends the query in a browser that does not count it', async () => {
    const fetch = answers(Response.json({}))
    vi.spyOn(URLSearchParams.prototype, 'size', 'get').mockReturnValue(undefined as unknown as number)
    await httpJson('/api').get('/orders', { query: { status: 'open' } }).finally(() => vi.restoreAllMocks())
    expect(fetch.mock.calls[0]![0]).toBe('/api/orders?status=open')
  })

  it('passes on that you cancelled', async () => {
    const cancelled = new DOMException('gone', 'AbortError')
    answers(cancelled)
    await expect(httpJson('/api').get('/', { signal: AbortSignal.abort() })).rejects.toBe(cancelled)
  })
})
