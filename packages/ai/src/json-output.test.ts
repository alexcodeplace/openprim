import { afterEach, describe, expect, it, vi } from 'vitest'
import { executeWithFallback, type AIRequest } from './index.js'
import { google } from './google.js'

const request: AIRequest = { model: 'fixture', messages: [{ role: 'user', content: 'Return JSON' }], responseFormat: 'json' }
function response(text: string) {
  return { candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }],
    usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0 } }
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('explicit JSON generation', () => {
  it.each(['{}', '[]', '"text"', '0', 'true', 'null'])('maps JSON mode and preserves valid JSON text %s', async text => {
    const content = '  ' + text + '\n'
    const fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body)).generationConfig.responseMimeType).toBe('application/json')
      return Response.json(response(content))
    })
    vi.stubGlobal('fetch', fetch)
    const adapter = google('synthetic-key')
    expect(adapter.supportsJsonOutput).toBe(true)
    expect((await adapter.callWithMetadata(request)).content).toBe(content)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it.each(['SAFETY', 'MAX_TOKENS'])('preserves non-normal %s metadata instead of hiding it behind a JSON error', async finishReason => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      candidates: [{ finishReason, content: { parts: [{ text: '' }] } }],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 0 },
    })))
    const result = await google('synthetic-key').callWithMetadata(request)
    expect(result.metadata.finishReason).toBe(finishReason)
    expect(result.content).toBe('')
  })

  it('omission preserves ordinary text and does not send a JSON setting', async () => {
    const fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body)).generationConfig).toBeUndefined()
      return Response.json(response('ordinary text'))
    })
    vi.stubGlobal('fetch', fetch)
    const plain: AIRequest = { model: request.model, messages: request.messages }
    expect((await google('synthetic-key').call(plain)).content).toBe('ordinary text')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it.each(['', '{broken', '```json\n{}\n```'])('rejects invalid JSON without leaking candidate text', async text => {
    const fetch = vi.fn(async () => Response.json(response(text)))
    vi.stubGlobal('fetch', fetch)
    await expect(google('synthetic-key').call(request)).rejects.toMatchObject({
      name: 'GenerationResponseError', code: 'invalid_response', message: 'Invalid generation response',
    })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it.each([null, false, '', 'json_object', {}, []].map(format => ({ format })))('rejects malformed requested format before creating a client: %j', async ({ format }) => {
    const createClient = vi.fn(() => ({ models: { generateContent: vi.fn(async () => response('{}')) } }))
    const malformed = { ...request, responseFormat: format } as unknown as AIRequest
    await expect(google('synthetic-key', { createClient }).call(malformed)).rejects.toMatchObject({
      name: 'GenerationControlError', code: 'invalid_request',
    })
    expect(createClient).not.toHaveBeenCalled()
  })

  it('does not silently downgrade unsupported fallback adapters', async () => {
    const call = vi.fn(async () => ({ content: '{}', provider: 'fixture', model: 'fixture',
      usage: { promptTokens: 0, completionTokens: 0 } }))
    await expect(executeWithFallback(request, [{ adapter: { provider: 'fixture', call } }])).rejects.toMatchObject({
      name: 'GenerationControlError', code: 'unsupported_capability',
    })
    expect(call).not.toHaveBeenCalled()
  })

  it('passes JSON MIME through the existing injected-client seam', async () => {
    const generateContent = vi.fn(async () => response('{}'))
    const adapter = google('synthetic-key', { createClient: () => ({ models: { generateContent } }) })
    await adapter.call(request)
    expect(generateContent).toHaveBeenCalledTimes(1)
    expect(generateContent).toHaveBeenCalledWith(expect.objectContaining({
      config: expect.objectContaining({ responseMimeType: 'application/json' }),
    }))
  })
})
