import { afterEach, describe, expect, it, vi } from 'vitest'
import { OutboundFetchError } from '@openprim/util/outbound-fetch'
import { classifyGoogleError, makeGoogleAdapter } from './google.js'
import type { AIRequest } from './index.js'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const request: AIRequest = { model: 'gemini-fixture', messages: [{ role: 'user', content: 'hello' }] }
const operations = {
  listModels: () => makeGoogleAdapter({ apiKey: 'synthetic-key' }).listModels(),
  generateContent: () => makeGoogleAdapter({ apiKey: 'synthetic-key' }).callWithMetadata(request),
}

describe('Google transport redirects (fetch with redirect manual, as Workers require)', () => {
  it.each(Object.keys(operations) as (keyof typeof operations)[])('%s sends redirect manual, never "error"', async name => {
    const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ models: [] }))
    vi.stubGlobal('fetch', fetch)
    await operations[name]().catch(() => undefined)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0]![1]?.redirect).toBe('manual')
  })

  it.each([301, 302, 303, 307, 308].flatMap(status => (Object.keys(operations) as (keyof typeof operations)[]).map(name => [name, status] as const)))(
    '%s: a %s answer is a FatalError, its body cancelled, the Location never requested with the key', async (name, status) => {
      const cancel = vi.fn(async () => undefined)
      const fetch = vi.fn(async () => new Response(new ReadableStream({ cancel }), {
        status, headers: { location: 'https://redirect-target.invalid/private-redirect-target' },
      }))
      vi.stubGlobal('fetch', fetch)
      const error = await operations[name]().catch((caught: unknown) => caught)
      expect(error).toMatchObject({ name: 'FatalError', message: 'Google generation request failed', retryable: false })
      expect(JSON.stringify(error)).not.toContain('private-redirect-target')
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(cancel).toHaveBeenCalled()
    })
})

it.each((Object.keys(operations) as (keyof typeof operations)[]).flatMap(name => [
  [name, 'invalid_request', { name: 'FatalError', retryable: false, failure: { reason: 'bad_request' } }],
  [name, 'network', { name: 'TransientError', retryable: true, failure: { reason: 'network' } }],
] as const))('%s: another try is only for a request that can be sent (%s)', async (name, code, expected) => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new OutboundFetchError(code) }))
  await expect(operations[name]()).rejects.toMatchObject(expected)
})

describe('Google invalid key answers', () => {
  const invalidKey = {
    error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT',
      details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID', domain: 'googleapis.com' }] },
  }
  const reasonOnly = { error: { code: 400, message: 'Bad request', status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } }
  const messageOnly = { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }

  it.each([
    ['the full answer', invalidKey], ['the reason alone', reasonOnly], ['the message alone', messageOnly],
  ].flatMap(([label, body]) => (Object.keys(operations) as (keyof typeof operations)[]).map(name => [name, label, body] as const)))(
    '%s: HTTP 400 with %s is an AuthError', async (name, _label, body) => {
      vi.stubGlobal('fetch', vi.fn(async () => Response.json(body, { status: 400 })))
      await expect(operations[name]()).rejects.toMatchObject({ name: 'AuthError', message: 'Google generation request failed' })
    })

  it.each(Object.keys(operations) as (keyof typeof operations)[])('%s: any other 400 stays a FatalError', async name => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      error: { code: 400, message: 'Invalid JSON payload received.', status: 'INVALID_ARGUMENT', details: [{ reason: 'BAD_REQUEST' }] },
    }, { status: 400 })))
    await expect(operations[name]()).rejects.toMatchObject({ name: 'FatalError' })
  })

  it('a 403 with the reason stays an AuthError and a 404 naming it is not one', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(invalidKey, { status: 403 })))
    await expect(operations.listModels()).rejects.toMatchObject({ name: 'AuthError' })
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(invalidKey, { status: 404 })))
    await expect(operations.listModels()).rejects.toMatchObject({ name: 'FatalError' })
  })

  it('an injected client\'s 400 "API key not valid" is an AuthError', async () => {
    const createClient = () => ({ models: {
      list: async () => { throw Object.assign(new Error('API key not valid. Please pass a valid API key.'), { status: 400 }) },
      generateContent: async () => { throw Object.assign(new Error('[400] API_KEY_INVALID'), { status: 400 }) },
    } })
    await expect(makeGoogleAdapter({ apiKey: 'synthetic-key', createClient }).listModels()).rejects.toMatchObject({ name: 'AuthError' })
    await expect(makeGoogleAdapter({ apiKey: 'synthetic-key', createClient }).callWithMetadata(request)).rejects.toMatchObject({ name: 'AuthError' })
  })

  it('classifyGoogleError maps a 400 naming the invalid key to AuthError and other 400s to FatalError', () => {
    expect(classifyGoogleError(400, 'API key not valid. Please pass a valid API key.', 'google').name).toBe('AuthError')
    expect(classifyGoogleError(400, 'API_KEY_INVALID', 'google').name).toBe('AuthError')
    expect(classifyGoogleError(400, 'Invalid JSON payload', 'google').name).toBe('FatalError')
  })
})
