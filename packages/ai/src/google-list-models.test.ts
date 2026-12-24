import { afterEach, describe, expect, it, vi } from 'vitest'
import { google, type GoogleGenAIClient } from './google.js'
import {
  AuthError, FatalError, GenerationControlError, GenerationResponseError, isModelListTruncatedError, ModelListTruncatedError,
  QuotaExhaustedError, RateLimitError, TransientError,
} from './index.js'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const model = (id: string, methods: string[], displayName?: string) => ({
  name: 'models/' + id, ...(displayName === undefined ? {} : { displayName }), supportedGenerationMethods: methods,
})

describe('google adapter listModels', () => {
  it('reads every page with the key in a header, keeps text-generation models, strips the prefix and labels them', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      expect(url.origin + url.pathname).toBe('https://generativelanguage.googleapis.com/v1beta/models')
      expect(url.searchParams.has('key')).toBe(false)
      expect(new Headers(init?.headers).get('x-goog-api-key')).toBe('synthetic-key')
      expect(init?.method).toBe('GET')
      expect(init?.redirect).toBe('manual')
      if (url.searchParams.get('pageToken') === null) {
        return Response.json({ models: [model('fixture-text-a', ['generateContent', 'countTokens'], 'Fixture A'),
          model('fixture-embed', ['embedContent'], 'Embedding')], nextPageToken: 'page-2' })
      }
      expect(url.searchParams.get('pageToken')).toBe('page-2')
      return Response.json({ models: [model('fixture-text-b', ['generateContent']), model('fixture-text-a', ['generateContent'], 'Again')] })
    })
    vi.stubGlobal('fetch', fetch)
    const models = await google('synthetic-key').listModels()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(models).toEqual([
      { id: 'fixture-text-a', label: 'Fixture A', capabilities: { generate: true }, output: 'unknown', systemInstruction: 'unknown' },
      { id: 'fixture-text-b', label: 'fixture-text-b', capabilities: { generate: true }, output: 'unknown', systemInstruction: 'unknown' },
    ])
  })

  it('skips entries that are not models or whose name is not a safe selector', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ models: [
      null, 'models/x', { name: 'tunedModels/fixture', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/../escape', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/fixture-ok', supportedGenerationMethods: 'generateContent' },
      model('fixture-good', ['generateContent'], ' '),
    ] })))
    expect(await google('synthetic-key').listModels()).toEqual([
      { id: 'fixture-good', label: 'fixture-good', capabilities: { generate: true }, output: 'unknown', systemInstruction: 'unknown' },
    ])
  })

  it('rejects with ModelListTruncatedError, never a partial list, when page 20 still names a next page', async () => {
    const fetch = vi.fn(async () => Response.json({ models: [model('fixture-text', ['generateContent'])], nextPageToken: 'again' }))
    vi.stubGlobal('fetch', fetch)
    const failure = await google('synthetic-key').listModels().catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ModelListTruncatedError)
    expect(failure).toMatchObject({ name: 'ModelListTruncatedError', code: 'model_list_truncated', retryable: false, provider: 'google', pagesRead: 20 })
    expect(isModelListTruncatedError(failure)).toBe(true)
    expect(fetch).toHaveBeenCalledTimes(20)
  })

  it('returns the list when the last page within the cap has no next page', async () => {
    let page = 0
    const fetch = vi.fn(async () => {
      page++
      return Response.json({ models: [model('fixture-' + page, ['generateContent'])], ...(page < 20 ? { nextPageToken: 'p' + page } : {}) })
    })
    vi.stubGlobal('fetch', fetch)
    const models = await google('synthetic-key').listModels()
    expect(fetch).toHaveBeenCalledTimes(20)
    expect(models.map((option) => option.id)).toEqual(Array.from({ length: 20 }, (_, index) => 'fixture-' + (index + 1)))
  })

  it('an injected client that keeps naming a next page is truncated the same way', async () => {
    const list = vi.fn(async () => ({ models: [], nextPageToken: 'again' }))
    const client: GoogleGenAIClient = { models: { list, generateContent: vi.fn() } }
    await expect(google('k', { createClient: () => client }).listModels()).rejects.toBeInstanceOf(ModelListTruncatedError)
    expect(list).toHaveBeenCalledTimes(20)
  })

  it('the structural guard accepts only the truncation shape', () => {
    expect(isModelListTruncatedError(new ModelListTruncatedError(20, 'google'))).toBe(true)
    expect(isModelListTruncatedError({ name: 'ModelListTruncatedError', code: 'model_list_truncated', retryable: false, pagesRead: 20 })).toBe(true)
    for (const value of [null, undefined, 'ModelListTruncatedError', new GenerationResponseError('google'),
      { name: 'ModelListTruncatedError', code: 'other', retryable: false, pagesRead: 20 },
      { name: 'ModelListTruncatedError', code: 'model_list_truncated', retryable: true, pagesRead: 20 }]) {
      expect(isModelListTruncatedError(value)).toBe(false)
    }
  })

  it.each([
    [401, {}, AuthError],
    [403, {}, AuthError],
    [429, { error: { status: 'RESOURCE_EXHAUSTED' } }, QuotaExhaustedError],
    [429, {}, RateLimitError],
    [503, {}, TransientError],
    [400, {}, FatalError],
    [404, {}, FatalError],
  ] as const)('types a %s answer, with no provider text in the message', async (status, body, Type) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...body, error: { message: 'provider says secret-detail', ...('error' in body ? body.error : {}) } }, { status })))
    const failure = await google('synthetic-key').listModels().catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Type)
    expect(String((failure as Error).message)).not.toContain('secret-detail')
  })

  it('a network failure is transient and a malformed page is an invalid response', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    await expect(google('synthetic-key').listModels()).rejects.toBeInstanceOf(TransientError)
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ models: 'nope' })))
    await expect(google('synthetic-key').listModels()).rejects.toBeInstanceOf(GenerationResponseError)
    vi.stubGlobal('fetch', vi.fn(async () => Response.json([])))
    await expect(google('synthetic-key').listModels()).rejects.toBeInstanceOf(GenerationResponseError)
  })

  it('a next-page token that is present but not a string is an invalid response, never the end of the list', async () => {
    for (const nextPageToken of [7, 0, null, false, true, {}, ['p2']]) {
      const fetch = vi.fn(async () => Response.json({ models: [model('fixture-text', ['generateContent'])], nextPageToken }))
      vi.stubGlobal('fetch', fetch)
      await expect(google('synthetic-key').listModels()).rejects.toBeInstanceOf(GenerationResponseError)
      expect(fetch).toHaveBeenCalledTimes(1)
    }
    const list = vi.fn(async () => ({ models: [model('fixture-injected', ['generateContent'])], nextPageToken: 42 }))
    const client: GoogleGenAIClient = { models: { list, generateContent: vi.fn() } }
    await expect(google('k', { createClient: () => client }).listModels()).rejects.toBeInstanceOf(GenerationResponseError)
  })

  it('an absent or empty next-page token ends the list', async () => {
    for (const page of [{}, { nextPageToken: '' }]) {
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ models: [model('fixture-text', ['generateContent'])], ...page })))
      expect((await google('synthetic-key').listModels()).map((option) => option.id)).toEqual(['fixture-text'])
    }
  })

  it('refuses a malformed key before any request', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    await expect(google('bad key\n').listModels()).rejects.toBeInstanceOf(AuthError)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('uses an injected client\'s models.list, and an injected client without one is unsupported', async () => {
    const list = vi.fn(async () => ({ models: [model('fixture-injected', ['generateContent'], 'Injected')] }))
    const client: GoogleGenAIClient = { models: { list, generateContent: vi.fn() } }
    expect(await google('k', { createClient: () => client }).listModels()).toEqual([
      { id: 'fixture-injected', label: 'Injected', capabilities: { generate: true }, output: 'unknown', systemInstruction: 'unknown' },
    ])
    expect(list).toHaveBeenCalledWith({ pageSize: 1000 })
    const bare: GoogleGenAIClient = { models: { generateContent: vi.fn() } }
    const failure = await google('k', { createClient: () => bare }).listModels().catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(GenerationControlError)
    expect((failure as GenerationControlError).code).toBe('unsupported_capability')
  })
})
