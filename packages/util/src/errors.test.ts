import { describe, expect, it, vi } from 'vitest'
import { BudgetExceededError } from './budget.js'
import { errorResponse, publicError } from './errors.js'

class SoldOut extends Error {
  get publicError() { return { code: 'SOLD_OUT', status: 409 } }
}
class WrongOrder extends Error {
  constructor(readonly field: string) { super('order 7 of ada@example.com: secret detail', { cause: new Error('password=1') }) }
  get publicError() { return { code: 'ORDER_VALIDATION', status: 422 } }
}
const answers = (code: unknown, status: unknown) => ({ publicError: { code, status } })

describe('publicError', () => {
  it('gives the code, the status and the field, and nothing else', () => {
    expect(publicError(new SoldOut('5 left, item 12'))).toEqual({ code: 'SOLD_OUT', status: 409, fields: [] })
    expect(publicError(new WrongOrder('email'))).toEqual({ code: 'ORDER_VALIDATION', status: 422, fields: [{ field: 'email', code: 'ORDER_VALIDATION' }] })
  })

  it.each([
    new Error('boom'), 'text', null, undefined, 7, {},
    { code: 'invalid_api_key', httpStatus: 401, status: 401 }, // what a provider answered us
    answers('X', 500), answers('X', 200), answers('X', 999), answers('X', 404.5), answers('X', '404'), answers('X', undefined), answers(undefined, 404), answers(7, 404),
    new BudgetExceededError({ resource: 'mail', limit: 1, used: 1, requested: 1 }), // a limit of our own, and trying again would not help
    { publicError: null }, { publicError: 404 }, { publicError: 'text' },
  ])('keeps everything else inside: %o', (error) => {
    expect(publicError(error)).toBeNull()
  })
})

describe('errorResponse', () => {
  const texts = {
    SOLD_OUT: 'Sorry, this is sold out.',
    ORDER_VALIDATION: 'Please check the form.',
    'ORDER_VALIDATION.email': 'Please enter your email.',
    INTERNAL: 'Something went wrong. Please try again.',
  }
  const read = async (error: unknown, inside = vi.fn()) => {
    const response = errorResponse(error, texts, { report: inside })
    return { status: response.status, type: response.headers.get('content-type'), body: await response.json(), inside }
  }

  it('answers with your text', async () => {
    const { status, type, body, inside } = await read(new SoldOut('5 left, item 12'))
    expect({ status, body }).toEqual({ status: 409, body: { error: { code: 'SOLD_OUT', message: texts.SOLD_OUT, fields: [] } } })
    expect(type).toContain('application/json')
    expect(inside).not.toHaveBeenCalled()
  })

  it('has a text for a field, or takes the one of the error', async () => {
    expect((await read(new WrongOrder('email'))).body).toEqual({ error: {
      code: 'ORDER_VALIDATION', message: 'Please check the form.', fields: [{ field: 'email', code: 'ORDER_VALIDATION', message: 'Please enter your email.' }],
    } })
    expect((await read(new WrongOrder('street'))).body.error.fields).toEqual([{ field: 'street', code: 'ORDER_VALIDATION', message: 'Please check the form.' }])
  })

  it('tells you about a service that does not answer, although visitors may know', async () => {
    const error = answers('LOGIN_UNAVAILABLE', 503)
    const { status, body, inside } = await read(error)
    expect({ status, code: body.error.code }).toEqual({ status: 503, code: 'LOGIN_UNAVAILABLE' })
    expect(inside).toHaveBeenCalledExactlyOnceWith(error)
  })

  it('tells nobody what broke, and tells you', async () => {
    const error = new Error('connect ECONNREFUSED 10.0.0.7:5432')
    const { status, body, inside } = await read(error)
    expect({ status, body }).toEqual({ status: 500, body: { error: { code: 'INTERNAL', message: texts.INTERNAL, fields: [] } } })
    expect(inside).toHaveBeenCalledExactlyOnceWith(error)
  })

  it('takes the general text when a code has none, also for a name that every object has', async () => {
    for (const code of ['NEW_CODE', 'constructor', '__proto__']) {
      expect((await read(answers(code, 404))).body.error).toEqual({ code, message: texts.INTERNAL, fields: [] })
    }
  })

  it('takes along the cookies of a renewed sign-in, and nothing about another body', () => {
    const answer = new Headers({ 'cache-control': 'no-store', 'content-type': 'text/html', 'content-length': '7', etag: '"page"' })
    answer.append('set-cookie', 'access=1; Path=/')
    answer.append('set-cookie', 'refresh=2; Path=/')
    const { headers } = errorResponse(new SoldOut(), texts, { answer })
    expect(headers.getSetCookie()).toEqual(['access=1; Path=/', 'refresh=2; Path=/'])
    expect(headers.get('cache-control')).toBe('no-store')
    expect(headers.get('content-type')).toContain('application/json')
    expect([headers.get('content-length'), headers.get('etag')]).toEqual([null, null])
  })

  it('is never kept for everybody, also when the page may be', () => {
    for (const name of ['cache-control', 'cdn-cache-control', 'surrogate-control']) {
      const { headers } = errorResponse(new SoldOut(), texts, { answer: new Headers({ [name]: 'public, max-age=60' }) })
      expect([...headers].filter(([name]) => name !== 'content-type')).toEqual([['cache-control', 'no-store']])
    }
    const own = errorResponse(new SoldOut(), texts, { answer: new Headers({ 'cache-control': 'private, no-store' }) })
    expect(own.headers.get('cache-control')).toBe('private, no-store')
  })

  it('writes to the console by default', () => {
    const write = vi.spyOn(console, 'error').mockImplementation(() => {})
    errorResponse(new Error('boom'), texts)
    expect(write).toHaveBeenCalledOnce()
    write.mockRestore()
  })
})
