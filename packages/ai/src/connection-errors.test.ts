import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeAnthropicAdapter } from './anthropic.js'
import { makeGoogleAdapter } from './google.js'
import { executeWithFallback, failureReasonOf, FatalError, TransientError, type AIAdapter, type AIRequest } from './index.js'
import { makeOpenAiCompatAdapter } from './openai-compat.js'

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
const makers = [['openai-compat', makeOpenAiCompatAdapter], ['anthropic', makeAnthropicAdapter], ['google', makeGoogleAdapter]] as const

afterEach(() => { vi.unstubAllGlobals() })

describe.each(makers)('%s without a connection', (provider, make) => {
  it.each(failures)('reports %s as a failure of the provider, and the next one is asked', async (_name, error) => {
    const fetch = vi.fn(async () => { throw error })
    vi.stubGlobal('fetch', fetch)
    const adapter: AIAdapter = make({ apiKey: 'synthetic-key' })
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
    const adapter: AIAdapter = make({ apiKey: 'synthetic-key' })
    const failure = await adapter.call(req).catch((thrown: unknown) => thrown)
    expect(failure).toBeInstanceOf(TransientError)
    expect(failureReasonOf(failure)).toBe('network')
  })
})

describe.each(makers.slice(0, 2))('%s', (_name, make) => {
  it('reports a key that can not be sent, without showing it', async () => {
    const adapter: AIAdapter = make({ apiKey: 'synthetic\nkey' })
    const failure = await adapter.call(req).catch((thrown: unknown) => thrown)
    expect(failure).toBeInstanceOf(FatalError)
    expect(failureReasonOf(failure)).toBe('bad_request')
    expect(String(failure)).not.toContain('synthetic')
    expect((failure as FatalError).cause).toBeUndefined()
  })
})

describe('an abort by the caller is no failure of the provider', () => {
  it.each(makers.slice(0, 2))('%s', async (_name, make) => {
    const aborted = new DOMException('This operation was aborted', 'AbortError')
    vi.stubGlobal('fetch', async () => { throw aborted })
    const adapter: AIAdapter = make({ apiKey: 'synthetic-key' })
    await expect(adapter.call(req)).rejects.toBe(aborted)
    const asked = vi.spyOn(next, 'call')
    await expect(executeWithFallback(req, [{ adapter }, { adapter: next }])).rejects.toBe(aborted)
    expect(asked).not.toHaveBeenCalled()
    asked.mockRestore()
  })

  it('google', async () => {
    const controller = new AbortController()
    vi.stubGlobal('fetch', async () => { controller.abort(); throw new DOMException('This operation was aborted', 'AbortError') })
    await expect(makeGoogleAdapter({ apiKey: 'synthetic-key' }).call({ ...req, signal: controller.signal })).rejects.toMatchObject({ name: 'GenerationControlError', code: 'canceled' })
  })
})
