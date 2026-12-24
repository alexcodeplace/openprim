import { describe, expect, it, vi } from 'vitest'
// Consume built package entrypoints, never source-relative adapters or core.
import {
  assertGenerationCapabilities,
  isGenerationControlError,
  type AIAdapter,
  type AIRequest,
  type AIResponse,
  type AIGenerationResponse,
} from '@openprim/ai'
import { google } from '@openprim/ai/google'

const request: AIRequest = { model: 'synthetic-selector', messages: [{ role: 'user', content: 'synthetic fixture' }] }

describe('public built generation package consumer', () => {
  it('compiles an unchanged legacy adapter and its required numeric usage', async () => {
    const response: AIResponse = { content: 'legacy', provider: 'legacy', model: request.model,
      usage: { promptTokens: 1, completionTokens: 2 } }
    const legacy: AIAdapter = { provider: 'legacy', call: async () => response }
    const tokens: number = (await legacy.call(request)).usage.promptTokens
    expect(tokens).toBe(1)
    expect(() => assertGenerationCapabilities(legacy, request, { requireMetadata: true })).toThrow()
    try {
      assertGenerationCapabilities(legacy, request, { requireMetadata: true })
    } catch (error) {
      expect(isGenerationControlError(error)).toBe(true)
    }
  })

  it('admits the rich exported operation and preserves truthful absence with one request', async () => {
    const generateContent = vi.fn(async () => ({
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"outcome":"PASS"}' }] } }],
    }))
    const adapter: AIAdapter = google('synthetic-key', {
      createClient: () => ({ models: { generateContent } }),
    })
    assertGenerationCapabilities(adapter, request, { requireMetadata: true })
    const response: AIGenerationResponse = await adapter.callWithMetadata!(request)
    expect(generateContent).toHaveBeenCalledTimes(1)
    expect(response.usage).toBeNull()
    expect(response.metadata).toMatchObject({
      finishReason: 'STOP', candidateBlocked: null, candidateBlockMetadataStatus: 'absent',
      providerModelVersion: null, responseId: null, usageStatus: 'unknown',
      billingUsage: { completeness: 'unknown', providerTokenCounts: {} },
    })
    await expect(adapter.call(request)).rejects.toMatchObject({ name: 'FatalError', retryable: false })
    expect(generateContent).toHaveBeenCalledTimes(2)
  })
})
