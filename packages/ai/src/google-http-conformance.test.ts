import { afterEach, describe, expect, it, vi } from 'vitest'
import { google } from './google.js'
import type { AIRequest } from './index.js'

const request: AIRequest = {
  model: 'gemini-fixture',
  messages: [{ role: 'user', content: [{ type: 'text', text: 'bounded synthetic fixture' },
    { type: 'image', image: { mediaType: 'image/png', data: 'AA==' } }] }],
}
const response = {
  modelVersion: 'gemini-fixture-revision',
  responseId: 'synthetic-response',
  candidates: [{ finishReason: 'STOP', safetyRatings: [{ blocked: false }],
    content: { role: 'model', parts: [{ text: '{"outcome":"PASS"}' }] } }],
  usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 2, thoughtsTokenCount: 1000,
    totalTokenCount: 1003, cachedContentTokenCount: 1, toolUsePromptTokenCount: 7,
    promptTokensDetails: [{ modality: 'TEXT', tokenCount: 1 }],
    candidatesTokensDetails: [{ modality: 'TEXT', tokenCount: 2 }],
    cacheTokensDetails: [{ modality: 'IMAGE', tokenCount: 1 }],
    toolUsePromptTokensDetails: [{ modality: 'TEXT', tokenCount: 7 }] },
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('Google REST transport conformance', () => {
  it.each([
    { label: 'explicit false', safetyRatings: [{ blocked: false }], candidateBlocked: false },
    { label: 'omitted ratings', safetyRatings: undefined, candidateBlocked: null },
    { label: 'omitted proto default', safetyRatings: [{}], candidateBlocked: null },
  ])('normalizes actual HTTP $label, image content, provenance and full billing evidence', async fixture => {
    const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.signal?.aborted).toBe(false)
      expect(JSON.parse(String(init?.body))).toMatchObject({
        contents: [{ role: 'user', parts: [{ text: 'bounded synthetic fixture' },
          { inlineData: { mimeType: 'image/png', data: 'AA==' } }] }],
      })
      return Response.json({ ...response, candidates: [{ ...response.candidates[0], safetyRatings: fixture.safetyRatings }] })
    })
    vi.stubGlobal('fetch', fetch)
    const result = await google('synthetic-key').callWithMetadata(request)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ content: '{"outcome":"PASS"}', model: 'gemini-fixture',
      usage: { promptTokens: 1, completionTokens: 2 },
      metadata: { candidateCount: 1, finishReason: 'STOP', candidateBlocked: fixture.candidateBlocked,
        providerModelVersion: 'gemini-fixture-revision', responseId: 'synthetic-response',
        billingUsage: { completeness: 'unknown', providerTokenCounts: {
          promptTokens: 1, completionTokens: 2, thoughtsTokens: 1000, totalTokens: 1003,
          cachedContentTokens: 1, toolUsePromptTokens: 7,
        }, providerTokenDetails: {
          prompt: [{ modality: 'TEXT', tokens: 1 }], completion: [{ modality: 'TEXT', tokens: 2 }],
          cachedContent: [{ modality: 'IMAGE', tokens: 1 }], toolUsePrompt: [{ modality: 'TEXT', tokens: 7 }],
        } } },
    })
  })

  it('malformed HTTP response metadata carries definitive response receipt, never a false block fact', async () => {
    const fetch = vi.fn(async () => Response.json({ ...response, candidates: [{
      ...response.candidates[0], safetyRatings: [{ blocked: 'false' }],
    }] }))
    vi.stubGlobal('fetch', fetch)
    await expect(google('synthetic-key').callWithMetadata(request)).rejects.toMatchObject({
      name: 'GenerationResponseError', code: 'invalid_response', submissionStatus: 'response_received',
      message: 'Invalid generation response',
    })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it.each([
    { candidates: [{ ...response.candidates[0], safetyRatings: [[]] }] },
    { promptFeedback: { safetyRatings: [[]] } },
    { promptFeedback: { safetyRatings: [{ blocked: 'false' }] } },
    { promptFeedback: { safetyRatings: [{ blocked: true }] } },
  ])('rejects actual HTTP malformed safety boundaries: %j', malformed => {
    const fetch = vi.fn(async () => Response.json({ ...response, ...malformed }))
    vi.stubGlobal('fetch', fetch)
    return expect(google('synthetic-key').callWithMetadata(request)).rejects.toMatchObject({
      code: 'invalid_response', submissionStatus: 'response_received', message: 'Invalid generation response',
    })
  })

  it('propagates cancellation through actual HTTP body consumption', async () => {
    let entered!: () => void
    const responseReceived = new Promise<void>(resolve => { entered = resolve })
    let transportSignal: AbortSignal | null | undefined
    const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      transportSignal = init?.signal
      return new Response(new ReadableStream<Uint8Array>({
        start(stream) {
          transportSignal?.addEventListener('abort', () => stream.error(new DOMException('Canceled', 'AbortError')), { once: true })
          entered()
        },
      }), { headers: { 'content-type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetch)
    const controller = new AbortController()
    const pending = google('synthetic-key').callWithMetadata({ ...request, signal: controller.signal })
    const rejected = expect(pending).rejects.toMatchObject({ code: 'canceled' })
    await responseReceived
    controller.abort()
    await rejected
    expect(transportSignal?.aborted).toBe(true)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it.each([429, 503])('makes one actual HTTP request on provider error %s without transport retries', async status => {
    const fetch = vi.fn(async () => Response.json({ error: {
      code: status, status: 'SYNTHETIC_PROVIDER_ERROR', message: 'synthetic error',
    } }, { status }))
    vi.stubGlobal('fetch', fetch)
    await expect(google('synthetic-key').callWithMetadata(request)).rejects.toMatchObject({
      name: status === 429 ? 'RateLimitError' : 'TransientError',
      message: 'Google generation request failed',
    })
    expect(fetch).toHaveBeenCalledTimes(1)
  })


  it('does not send when canceled while mapping request content', async () => {
    const controller = new AbortController()
    const fetch = vi.fn(async () => Response.json(response))
    vi.stubGlobal('fetch', fetch)
    const message = { role: 'user' as const, get content() {
      controller.abort()
      return 'canceled during mapping'
    } }
    await expect(google('synthetic-key').callWithMetadata({
      model: request.model, messages: [message], signal: controller.signal,
    })).rejects.toMatchObject({ code: 'canceled' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('preserves system instruction, ordered messages and explicit zero options on the wire', async () => {
    const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-fixture:generateContent')
      expect(init?.method).toBe('POST')
      expect(init?.redirect).toBe('manual')
      expect(new Headers(init?.headers).get('x-goog-api-key')).toBe('synthetic-key')
      expect(String(url)).not.toContain('synthetic-key')
      expect(JSON.parse(String(init?.body))).toEqual({
        systemInstruction: { parts: [{ text: 'system instruction' }] },
        contents: [
          { role: 'user', parts: [{ text: 'question' }] },
          { role: 'model', parts: [{ text: 'answer' }] },
        ],
        generationConfig: { maxOutputTokens: 32, temperature: 0, stopSequences: ['END'] },
      })
      return Response.json(response)
    })
    vi.stubGlobal('fetch', fetch)
    await google('synthetic-key').callWithMetadata({
      model: 'models/gemini-fixture',
      messages: [{ role: 'system', content: 'system instruction' },
        { role: 'user', content: 'question' }, { role: 'assistant', content: 'answer' }],
      maxTokens: 32, temperature: 0, stop: 'END',
    })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it.each(['https://foreign.invalid/model', '../secret', 'models/a/b', 'model?key=x'])(
    'rejects an unsafe model selector before sending: %s', async model => {
      const fetch = vi.fn()
      vi.stubGlobal('fetch', fetch)
      await expect(google('synthetic-key').callWithMetadata({
        ...request, model,
      })).rejects.toMatchObject({ name: 'FatalError' })
      expect(fetch).not.toHaveBeenCalled()
    },
  )

  it.each([401, 403, 400, 404, 429, 503])('sanitizes provider error %s without retrying', async status => {
    const fetch = vi.fn(async () => Response.json({
      error: { status: status === 429 ? 'RESOURCE_EXHAUSTED' : 'FAILURE',
        message: 'private-provider-payload synthetic-key' },
    }, { status }))
    vi.stubGlobal('fetch', fetch)
    await expect(google('synthetic-key').callWithMetadata(request))
      .rejects.toMatchObject({ name: status === 401 || status === 403 ? 'AuthError'
        : status === 429 ? 'QuotaExhaustedError' : status >= 500 ? 'TransientError' : 'FatalError',
        message: 'Google generation request failed' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('sanitizes network failures and never retries', async () => {
    const fetch = vi.fn(async () => { throw new TypeError('private transport body synthetic-key') })
    vi.stubGlobal('fetch', fetch)
    await expect(google('synthetic-key').callWithMetadata(request))
      .rejects.toMatchObject({ name: 'TransientError', message: 'Google generation request failed' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it.each(['{', 'null', '[]'])('rejects malformed or non-object successful JSON: %s', async body => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body)))
    await expect(google('synthetic-key').callWithMetadata(request))
      .rejects.toMatchObject({ name: 'GenerationResponseError', submissionStatus: 'response_received' })
  })

  it.each(['declared', 'streamed'] as const)('bounds %s response bytes and cancels overflow', async mode => {
    const cancel = vi.fn()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
      start(stream) { stream.enqueue(new Uint8Array(mode === 'streamed' ? 16 * 1024 * 1024 + 1 : 1)) },
      cancel,
    }), mode === 'declared' ? { headers: { 'content-length': String(16 * 1024 * 1024 + 1) } } : {})))
    await expect(google('synthetic-key').callWithMetadata(request))
      .rejects.toMatchObject({ name: 'GenerationResponseError' })
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it.each(['cancel', 'deadline'] as const)('rejects %s before any transport dispatch', async mode => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const controller = new AbortController()
    controller.abort()
    await expect(google('synthetic-key').callWithMetadata({
      ...request, ...(mode === 'cancel' ? { signal: controller.signal } : { deadlineMs: Date.now() - 1 }),
    })).rejects.toMatchObject({ code: mode === 'cancel' ? 'canceled' : 'deadline_exceeded' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('rejects a late response even when a transport ignores deadline cancellation', async () => {
    vi.useFakeTimers()
    let resolve!: (response: Response) => void
    const fetch = vi.fn(() => new Promise<Response>(done => { resolve = done }))
    vi.stubGlobal('fetch', fetch)
    const pending = google('synthetic-key').callWithMetadata({
      ...request, deadlineMs: Date.now() + 20,
    })
    const rejected = expect(pending).rejects.toMatchObject({ code: 'deadline_exceeded' })
    await vi.advanceTimersByTimeAsync(20)
    await rejected
    resolve(Response.json(response))
    await vi.advanceTimersByTimeAsync(1)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
  it.each(['invalid key', 'invalid\nkey'])('rejects invalid credentials without dispatch', async apiKey => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    await expect(google(apiKey).callWithMetadata(request))
      .rejects.toMatchObject({ name: 'AuthError', message: 'Google generation request failed' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('preserves rich text exactly while retaining the legacy trimmed result', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      ...response, candidates: [{ ...response.candidates[0],
        content: { parts: [{ text: ' padded response ' }] } }],
    })))
    const adapter = google('synthetic-key')
    expect((await adapter.callWithMetadata(request)).content).toBe(' padded response ')
    expect((await adapter.call(request)).content).toBe('padded response')
  })

})
