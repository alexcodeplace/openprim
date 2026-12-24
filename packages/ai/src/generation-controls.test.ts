import { afterEach, describe, expect, it, vi } from 'vitest'
import { assertGenerationCapabilities, executeWithFallback, GenerationControlError, isGenerationControlError, GenerationResponseError, isGenerationResponseError, type AIRequest, type AIAdapter, type AIResponse } from './index.js'
import { anthropic } from './anthropic.js'
import { openaiCompat } from './openai-compat.js'
import { createMock } from './mock.js'
import { google, mapGeminiResponseWithMetadata, type GeminiResponse } from './google.js'

const req: AIRequest = { model: 'configured-alias', messages: [{ role: 'user', content: 'bounded fixture' }] }
const body: GeminiResponse = {
  modelVersion: 'actual-revision', responseId: 'request-id',
  candidates: [{ finishReason: 'STOP', safetyRatings: [{ blocked: false }], content: { parts: [{ text: '{"outcome":"PASS"}' }] } }],
  usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 2 },
}
afterEach(() => vi.useRealTimers())

describe('generation capability admission', () => {
  it('rejects absent capabilities, invalid deadlines and pre-aborted signals', () => {
    expect(() => assertGenerationCapabilities({ provider: 'foreign' }, { ...req, deadlineMs: Date.now() + 10 })).toThrow(GenerationControlError)
    expect(() => assertGenerationCapabilities({ provider: 'foreign' }, { ...req, signal: new AbortController().signal })).toThrow(GenerationControlError)
    expect(() => assertGenerationCapabilities({ provider: 'foreign' }, { ...req, deadlineMs: NaN })).toThrow(GenerationControlError)
    expect(() => assertGenerationCapabilities({ provider: 'foreign', supportsDeadline: true }, { ...req, deadlineMs: Date.now() - 1 })).toThrow(GenerationControlError)
    const controller = new AbortController()
    controller.abort()
    expect(() => assertGenerationCapabilities({ provider: 'foreign', supportsCancellation: true }, { ...req, signal: controller.signal })).toThrow(GenerationControlError)
    expect(isGenerationControlError({ name: 'GenerationControlError', retryable: false, code: 'canceled' })).toBe(true)
    expect(isGenerationControlError({ name: 'GenerationControlError', retryable: true, code: 'canceled' })).toBe(false)
    expect(isGenerationControlError(null)).toBe(false)
  })

  it('structural control-error guard never coerces malformed codes', () => {
    const throwingCode = { toString() { throw new Error('must not coerce') } }
    for (const code of [throwingCode, {}, null, undefined, 123, ['canceled']]) {
      expect(isGenerationControlError({ name: 'GenerationControlError', retryable: false, code })).toBe(false)
    }
  })

  it('structural guards reject throwing property getters without leaking an exception', () => {
    const malformed = { get code() { throw new Error('must not escape') } }
    expect(isGenerationControlError(malformed)).toBe(false)
    expect(isGenerationResponseError(malformed)).toBe(false)
  })

  it('keeps legacy consumer source types and explicitly admits rich capability', async () => {
    const response: AIResponse = { content: 'legacy', model: req.model, provider: 'legacy',
      usage: { promptTokens: 1, completionTokens: 2 } }
    const legacy: AIAdapter = { provider: 'legacy', call: async () => response }
    const promptTokens: number = (await legacy.call(req)).usage.promptTokens
    expect(promptTokens).toBe(1)
    expect(() => assertGenerationCapabilities(legacy, req)).not.toThrow()
    expect(() => assertGenerationCapabilities(legacy, req, { requireMetadata: true })).toThrow(GenerationControlError)
    expect(() => assertGenerationCapabilities(google('fixture'), req, { requireMetadata: true })).not.toThrow()
  })

  it('fallback admission rejects an unsupported external adapter before call', async () => {
    const call = vi.fn()
    await expect(executeWithFallback({ ...req, deadlineMs: Date.now() + 1000 },
      [{ adapter: { provider: 'external', call } }])).rejects.toMatchObject({ code: 'unsupported_capability' })
    expect(call).not.toHaveBeenCalled()
  })

  it('unsupported built-in adapters fail before provider I/O', async () => {
    const adapters = [
      anthropic('fixture'),
      openaiCompat('fixture'),
      createMock(),
    ]
    for (const adapter of adapters) {
      await expect(adapter.call({ ...req, deadlineMs: Date.now() + 1000 })).rejects.toMatchObject({ code: 'unsupported_capability' })
      await expect(adapter.call({ ...req, signal: new AbortController().signal })).rejects.toMatchObject({ code: 'unsupported_capability' })
    }
  })
})

describe('Google truthful metadata', () => {
  it('separates configured selector, reported identity and response id', () => {
    const result = mapGeminiResponseWithMetadata(body, 'google', req.model)
    expect(result.model).toBe('configured-alias')
    expect(result.metadata).toEqual({
      candidateCount: 1, selectedCandidateIndex: 0, finishReason: 'STOP',
      promptBlockReason: null, candidateBlocked: false, candidateBlockMetadataStatus: 'reported', providerModelVersion: 'actual-revision',
      responseId: 'request-id', usageStatus: 'reported',
      billingUsage: { completeness: 'unknown', providerTokenCounts: { promptTokens: 1, completionTokens: 2 }, providerTokenDetails: {} },
    })
    expect(result.content).toBe('{"outcome":"PASS"}')
    expect(result.usage).toEqual({ promptTokens: 1, completionTokens: 2 })
  })

  it.each(['STOP', 'MAX_TOKENS', 'SAFETY', 'RECITATION', 'OTHER', 'LANGUAGE', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'MALFORMED_FUNCTION_CALL', 'IMAGE_SAFETY', 'UNEXPECTED_TOOL_CALL', 'TOO_MANY_TOOL_CALLS', 'NO_IMAGE', 'FINISH_REASON_UNSPECIFIED', 'unknown', undefined])('preserves finish %s without laundering it into STOP', finishReason => {
    const result = mapGeminiResponseWithMetadata({ candidates: [{ finishReason, content: { parts: [{ text: '{}' }] } }] }, 'google', req.model)
    expect(result.metadata.finishReason).toBe(finishReason ?? null)
    expect(result.usage).toBeNull()
  })

  it('does not echo model identity, zero missing usage or select ambiguous candidates', () => {
    const missing = mapGeminiResponseWithMetadata({}, 'google', req.model)
    expect(missing.usage).toBeNull()
    expect(missing.metadata).toMatchObject({ usageStatus: 'unknown', providerModelVersion: null, responseId: null, candidateCount: 0, selectedCandidateIndex: null, candidateBlocked: null })
    const ambiguous = mapGeminiResponseWithMetadata({ candidates: [...body.candidates!, ...body.candidates!], text: '{}' }, 'google', req.model)
    expect(ambiguous.content).toBe('')
    expect(ambiguous.metadata).toMatchObject({ candidateCount: 2, selectedCandidateIndex: null, finishReason: null })
  })

  it.each([
    undefined, {}, { promptTokenCount: 1 }, { candidatesTokenCount: 2 },
  ])('unknown or malformed usage remains null: %j', usageMetadata => {
    expect(mapGeminiResponseWithMetadata({ ...body, usageMetadata }, 'google', req.model).usage).toBeNull()
  })

  it('preserves explicitly reported zero usage and both block surfaces', () => {
    const result = mapGeminiResponseWithMetadata({ ...body, usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0 },
      promptFeedback: { blockReason: 'SAFETY' }, candidates: [{ ...body.candidates![0], safetyRatings: [{ blocked: true }] }] }, 'google', req.model)
    expect(result.usage).toEqual({ promptTokens: 0, completionTokens: 0 })
    expect(result.metadata).toMatchObject({ promptBlockReason: 'SAFETY', candidateBlocked: true })
  })

  it('does not use convenience text for a missing/incomplete candidate', () => {
    expect(mapGeminiResponseWithMetadata({ text: '{}' }, 'google', req.model).content).toBe('')
    expect(mapGeminiResponseWithMetadata({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{}', thought: true }] } }] }, 'google', req.model).content).toBe('')
  })

  it.each([undefined, [], [{}], [{ blocked: false }, {}]])('missing or incomplete block metadata remains unknown: %j', safetyRatings => {
    const result = mapGeminiResponseWithMetadata({ ...body, candidates: [{ ...body.candidates![0], safetyRatings }] }, 'google', req.model)
    expect(result.metadata.candidateBlocked).toBeNull()
    expect(result.metadata.candidateBlockMetadataStatus).toBe('absent')
  })

  it('preserves explicit blocking even when another rating is incomplete', () => {
    const result = mapGeminiResponseWithMetadata({ ...body, candidates: [{ ...body.candidates![0], safetyRatings: [{ blocked: true }, {}] }] }, 'google', req.model)
    expect(result.metadata.candidateBlocked).toBe(true)
  })

  it('preserves billable reasoning, total, cache and tool token evidence without claiming cost completeness', () => {
    const result = mapGeminiResponseWithMetadata({ ...body, usageMetadata: {
      promptTokenCount: 1, candidatesTokenCount: 2, thoughtsTokenCount: 1000, totalTokenCount: 1003,
      cachedContentTokenCount: 1, toolUsePromptTokenCount: 7,
    } }, 'google', req.model)
    expect(result.usage).toEqual({ promptTokens: 1, completionTokens: 2 })
    expect(result.metadata.billingUsage).toEqual({ completeness: 'unknown', providerTokenCounts: {
      promptTokens: 1, completionTokens: 2, thoughtsTokens: 1000, totalTokens: 1003,
      cachedContentTokens: 1, toolUsePromptTokens: 7,
    }, providerTokenDetails: {} })
  })

  it.each([-1, 0.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity])('malformed billable counts %s fail the completed-response contract', count => {
    expect(() => mapGeminiResponseWithMetadata({ ...body, usageMetadata: {
      promptTokenCount: 1, candidatesTokenCount: 2, thoughtsTokenCount: count,
      totalTokenCount: count, cachedContentTokenCount: count, toolUsePromptTokenCount: count,
    } }, 'google', req.model)).toThrow(GenerationResponseError)
  })

  it('preserves bounded modality evidence and omitted entry fields without invented defaults', () => {
    const result = mapGeminiResponseWithMetadata({ ...body, usageMetadata: {
      promptTokenCount: 1, candidatesTokenCount: 2,
      promptTokensDetails: [{ modality: 'TEXT', tokenCount: 1 }, { modality: 'IMAGE' }],
      candidatesTokensDetails: [{ modality: 'TEXT', tokenCount: 2 }],
      cacheTokensDetails: [{ modality: 'IMAGE', tokenCount: 0 }],
      toolUsePromptTokensDetails: [{}],
      unknownProviderCounts: 999,
    } as unknown as GeminiResponse['usageMetadata'] }, 'google', req.model)
    expect(result.metadata.billingUsage).toEqual({ completeness: 'unknown',
      providerTokenCounts: { promptTokens: 1, completionTokens: 2 },
      providerTokenDetails: {
        prompt: [{ modality: 'TEXT', tokens: 1 }, { modality: 'IMAGE', tokens: null }],
        completion: [{ modality: 'TEXT', tokens: 2 }],
        cachedContent: [{ modality: 'IMAGE', tokens: 0 }],
        toolUsePrompt: [{ modality: null, tokens: null }],
      } })
  })

  it.each([
    'bad', null, [null], [{ modality: 123, tokenCount: 1 }], [{ modality: '', tokenCount: 1 }],
    [{ modality: 'X'.repeat(65), tokenCount: 1 }], [{ modality: 'TEXT', tokenCount: -1 }],
    [{ modality: 'TEXT', tokenCount: 0.5 }], [{ modality: 'TEXT', tokenCount: Number.MAX_SAFE_INTEGER + 1 }],
    Array.from({ length: 33 }, () => ({ modality: 'TEXT', tokenCount: 1 })),
  ])('malformed or oversized modality details fail without silent omission: %j', promptTokensDetails => {
    expect(() => mapGeminiResponseWithMetadata({ ...body, usageMetadata: {
      promptTokenCount: 1, candidatesTokenCount: 2, promptTokensDetails,
    } as unknown as GeminiResponse['usageMetadata'] }, 'google', req.model)).toThrow(GenerationResponseError)
  })

  it.each([null, {}, [[]], [null], [false], [{ blocked: 'false' }]])('rejects malformed candidate and prompt safety ratings: %j', safetyRatings => {
    for (const malformed of [
      { ...body, candidates: [{ ...body.candidates![0], safetyRatings }] },
      { ...body, promptFeedback: { safetyRatings } },
      { ...body, candidates: [body.candidates![0], { safetyRatings }] },
    ]) {
      expect(() => mapGeminiResponseWithMetadata(malformed as unknown as GeminiResponse, 'google', req.model)).toThrow(GenerationResponseError)
    }
  })

  it('explicit prompt safety blocking cannot disappear behind a STOP candidate', () => {
    expect(() => mapGeminiResponseWithMetadata({ ...body, promptFeedback: {
      safetyRatings: [{ blocked: true }],
    } }, 'google', req.model)).toThrow(GenerationResponseError)
  })

  it('malformed block metadata is never treated as unblocked', () => {
    const invalid = { ...body, candidates: [{ ...body.candidates![0], safetyRatings: [{ blocked: 'false' }] }] } as unknown as GeminiResponse
    expect(() => mapGeminiResponseWithMetadata(invalid, 'google', req.model)).toThrow(GenerationResponseError)
    expect(() => mapGeminiResponseWithMetadata({ ...body, promptFeedback: 'bad' } as unknown as GeminiResponse, 'google', req.model)).toThrow(GenerationResponseError)
    expect(() => mapGeminiResponseWithMetadata({ candidates: [null] } as unknown as GeminiResponse, 'google', req.model)).toThrow(GenerationResponseError)
  })

  it.each([
    { candidates: 'bad' }, { candidates: [{ finishReason: 123 }] },
    { modelVersion: {} }, { responseId: [] }, { candidates: [{ safetyRatings: 'bad' }] },
    { candidates: [{ safetyRatings: [null] }] }, { candidates: [{ content: { parts: 'bad' } }] },
    { candidates: [{ content: { parts: [{ text: 123 }] } }] },
  ])('malformed present response fields fail a sanitized definitive-response contract: %j', malformed => {
    try {
      mapGeminiResponseWithMetadata(malformed as unknown as GeminiResponse, 'google', req.model)
      throw new Error('expected response validation error')
    } catch (error) {
      expect(error).toBeInstanceOf(GenerationResponseError)
      expect(isGenerationResponseError(error)).toBe(true)
      expect(error).toMatchObject({ code: 'invalid_response', submissionStatus: 'response_received',
        retryable: false, message: 'Invalid generation response' })
    }
    expect(isGenerationResponseError({ code: { toString() { throw new Error('must not coerce') } } })).toBe(false)
  })

  it('adapter distinguishes a malformed completed response from ambiguous control/network failures', async () => {
    const adapter = google('fixture', {
      createClient: () => ({ models: {
        generateContent: async () => ({ ...body, modelVersion: 123 }),
      } }),
    })
    await expect(adapter.callWithMetadata(req)).rejects.toMatchObject({
      code: 'invalid_response', submissionStatus: 'response_received', provider: 'google',
    })
  })

  it('makes exactly one provider request per rich or legacy invocation', async () => {
    const generateContent = vi.fn(async () => body)
    const adapter = google('fixture', { createClient: () => ({ models: { generateContent } }) })
    await adapter.callWithMetadata(req)
    expect(generateContent).toHaveBeenCalledTimes(1)
    await adapter.call(req)
    expect(generateContent).toHaveBeenCalledTimes(2)
  })

  it('redacts raw provider errors from safe typed failures', async () => {
    const adapter = google('fixture', {
      createClient: () => ({ models: {
        generateContent: async () => { throw { status: 403, message: 'private body api-key=fixture-secret' } },
      } }),
    })
    await expect(adapter.callWithMetadata(req)).rejects.toMatchObject({ name: 'AuthError', message: 'Google generation request failed' })
  })

  it('rich response returns unknown usage; legacy call fails safely', async () => {
    const adapter = google('fixture', { createClient: () => ({ models: { generateContent: async () => ({ ...body, usageMetadata: undefined }) } }) })
    expect((await adapter.callWithMetadata(req)).usage).toBeNull()
    await expect(adapter.call(req)).rejects.toMatchObject({ name: 'FatalError', retryable: false })
  })
})

describe('Google enforced controls', () => {
  it('expired and pre-aborted requests never create the client', async () => {
    const createClient = vi.fn()
    const adapter = google('fixture', { createClient })
    await expect(adapter.callWithMetadata({ ...req, deadlineMs: Date.now() - 1 })).rejects.toMatchObject({ code: 'deadline_exceeded' })
    const controller = new AbortController()
    controller.abort()
    await expect(adapter.call({ ...req, signal: controller.signal })).rejects.toMatchObject({ code: 'canceled' })
    expect(createClient).not.toHaveBeenCalled()
  })

  it.each(['call', 'callWithMetadata'] as const)('aborts SDK and rejects a hung %s at deadline', async method => {
    vi.useFakeTimers()
    let sdkSignal: AbortSignal | undefined
    const adapter = google('fixture', {
      createClient: () => ({ models: {
        generateContent: async params => { sdkSignal = params.config?.abortSignal; return new Promise(() => {}) },
      } }),
    })
    const result = adapter[method]({ ...req, deadlineMs: Date.now() + 20 })
    const rejected = expect(result).rejects.toMatchObject({ code: 'deadline_exceeded', retryable: false })
    await vi.advanceTimersByTimeAsync(20)
    await rejected
    expect(sdkSignal?.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('caller cancellation aborts SDK even when transport ignores it', async () => {
    let sdkSignal: AbortSignal | undefined
    const adapter = google('fixture', {
      createClient: () => ({ models: {
        generateContent: async params => { sdkSignal = params.config?.abortSignal; return new Promise(() => {}) },
      } }),
    })
    const controller = new AbortController()
    const result = adapter.callWithMetadata({ ...req, signal: controller.signal })
    await Promise.resolve()
    controller.abort()
    await expect(result).rejects.toMatchObject({ code: 'canceled' })
    expect(sdkSignal?.aborted).toBe(true)
  })

  it('checks deadline after response mapping as well as provider completion', async () => {
    vi.useFakeTimers()
    const start = Date.now()
    const raw = { ...body, get modelVersion() { vi.setSystemTime(start + 30); return 'revision' } }
    const adapter = google('fixture', {
      createClient: () => ({ models: {
        generateContent: async () => raw,
      } }),
    })
    await expect(adapter.callWithMetadata({ ...req, deadlineMs: start + 20 })).rejects.toMatchObject({ code: 'deadline_exceeded' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('refuses a late result even before the deadline timer runs', async () => {
    vi.useFakeTimers()
    const start = Date.now()
    const adapter = google('fixture', {
      createClient: () => ({ models: {
        generateContent: async () => { vi.setSystemTime(start + 30); return body },
      } }),
    })
    await expect(adapter.callWithMetadata({ ...req, deadlineMs: start + 20 })).rejects.toMatchObject({ code: 'deadline_exceeded' })
    expect(vi.getTimerCount()).toBe(0)
  })
})
