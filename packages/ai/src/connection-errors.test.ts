import { afterEach, describe, expect, it, vi } from 'vitest'
import { anthropic } from './anthropic.js'
import { google } from './google.js'
import { executeWithFallback, failureReasonOf, FatalError, TransientError, type AIAdapter, type AIRequest } from './index.js'
import { openaiCompat } from './openai-compat.js'

const req: AIRequest = { model: 'some-model', messages: [{ role: 'user', content: 'hi' }] }
const next: AIAdapter = {
  provider: 'next',
  call: async ({ model }) => ({ content: 'from the next one', model, provider: 'next', usage: { promptTokens: 1, completionTokens: 1 } }),
}
// As Node throws them: the reason is in the cause.
const failed = (code: string) => new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) })
const failures: [string, unknown][] = [
  ['an unknown host', failed('ENOTFOUND')],
  ['a refused connection', failed('ECONNREFUSED')],
  ['a connection that is cut', failed('ECONNRESET')],
  ['a connection that takes too long', failed('UND_ERR_CONNECT_TIMEOUT')],
  ['a time limit', new DOMException('The operation timed out', 'TimeoutError')],
  ['a connection lost in a Worker', new Error('Network connection lost.')],
]
const makers = [['openai-compat', openaiCompat], ['anthropic', anthropic], ['google', google]] as const

afterEach(() => { vi.unstubAllGlobals() })

describe.each(makers)('%s without a connection', (provider, make) => {
  it.each(failures)('reports %s as a failure of the provider, and the next one is asked', async (_name, error) => {
    const fetch = vi.fn(async () => { throw error })
    vi.stubGlobal('fetch', fetch)
    const adapter: AIAdapter = make('synthetic-key')
    const failure: unknown = await adapter.call(req).catch((thrown: unknown) => thrown)
    expect(failure).toBeInstanceOf(TransientError)
    expect(failure).toMatchObject({ provider })
    expect(failureReasonOf(failure)).toBe('network')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect((await executeWithFallback(req, [{ adapter }, { adapter: next }])).content).toBe('from the next one')
  })
})

describe.each(makers)('%s', (_name, make) => {
  it('reports an answer that breaks off in the same way', async () => {
    const body = new ReadableStream({ pull(controller) { controller.error(new TypeError('terminated')) } })
    vi.stubGlobal('fetch', async () => new Response(body))
    const adapter: AIAdapter = make('synthetic-key')
    const failure = await adapter.call(req).catch((thrown: unknown) => thrown)
    expect(failure).toBeInstanceOf(TransientError)
    expect(failureReasonOf(failure)).toBe('network')
  })
})

describe.each(makers.slice(0, 2))('%s', (_name, make) => {
  it('reports a key that can not be sent, without showing it', async () => {
    const adapter: AIAdapter = make('synthetic\nkey')
    const failure = await adapter.call(req).catch((thrown: unknown) => thrown)
    expect(failure).toBeInstanceOf(FatalError)
    expect(failureReasonOf(failure)).toBe('bad_request')
    expect(String(failure)).not.toContain('synthetic')
    expect((failure as FatalError).cause).toBeUndefined()
  })
})

describe.each(makers.slice(0, 2))('%s', (provider, make) => {
  it.each([301, 302, 303, 307, 308])('does not follow a redirect (%s), so the key stays with the provider', async (status) => {
    const cancel = vi.fn(async () => undefined)
    const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(new ReadableStream({ cancel }), { status, headers: { location: 'https://elsewhere.invalid/' } }))
    vi.stubGlobal('fetch', fetch)
    const adapter: AIAdapter = make('synthetic-key')
    const failure = await adapter.call(req).catch((thrown: unknown) => thrown)
    expect(failure).toBeInstanceOf(FatalError)
    expect(failure).toMatchObject({ provider, message: expect.stringContaining('redirect') })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0]![1]?.redirect).toBe('manual')
    expect(cancel).toHaveBeenCalled()
  })
})

describe('an abort by the caller is no failure of the provider', () => {
  it.each(makers.slice(0, 2))('%s', async (_name, make) => {
    const aborted = new DOMException('This operation was aborted', 'AbortError')
    vi.stubGlobal('fetch', async () => { throw aborted })
    const adapter: AIAdapter = make('synthetic-key')
    await expect(adapter.call(req)).rejects.toBe(aborted)
    const asked = vi.spyOn(next, 'call')
    await expect(executeWithFallback(req, [{ adapter }, { adapter: next }])).rejects.toBe(aborted)
    expect(asked).not.toHaveBeenCalled()
    asked.mockRestore()
  })

  it('google', async () => {
    const controller = new AbortController()
    vi.stubGlobal('fetch', async () => { controller.abort(); throw new DOMException('This operation was aborted', 'AbortError') })
    await expect(google('synthetic-key').call({ ...req, signal: controller.signal })).rejects.toMatchObject({ name: 'GenerationControlError', code: 'canceled' })
  })
})
