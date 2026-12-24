import { assertGenerationCapabilities, isGenerationControlError, isGenerationResponseError,
  type AIAdapter, type AIRequest, type AIResponse, type AIGenerationResponse } from '@openprim/ai'
import { google } from '@openprim/ai/google'

const request: AIRequest = { model: 'fixture', messages: [{ role: 'user', content: 'synthetic' }] }
const legacyResponse: AIResponse = { model: request.model, provider: 'legacy', content: 'legacy',
  usage: { promptTokens: 1, completionTokens: 2 } }
const legacyAdapter: AIAdapter = { provider: 'legacy', call: async () => legacyResponse }
const tokens: number = (await legacyAdapter.call(request)).usage.promptTokens
if (tokens !== 1) throw new Error('legacy usage mismatch')
try {
  assertGenerationCapabilities(legacyAdapter, request, { requireMetadata: true })
  throw new Error('missing rich capability was admitted')
} catch (error) {
  if (!isGenerationControlError(error)) throw error
}
let calls = 0
const richAdapter: AIAdapter = google('synthetic', {
  createClient: () => ({ models: { async generateContent() {
    calls++
    return { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"outcome":"PASS"}' }] } }],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 2, thoughtsTokenCount: 1000, totalTokenCount: 1003,
        promptTokensDetails: [{ modality: 'TEXT', tokenCount: 1 }],
        candidatesTokensDetails: [{ modality: 'TEXT', tokenCount: 2 }] } }
  } } }),
})
assertGenerationCapabilities(richAdapter, request, { requireMetadata: true })
const richResponse: AIGenerationResponse = await richAdapter.callWithMetadata!(request)
if (calls !== 1 || richResponse.metadata.candidateBlocked !== null ||
    richResponse.metadata.billingUsage.completeness !== 'unknown' ||
    richResponse.metadata.billingUsage.providerTokenCounts.thoughtsTokens !== 1000 ||
    richResponse.metadata.billingUsage.providerTokenCounts.totalTokens !== 1003 ||
    richResponse.metadata.billingUsage.providerTokenDetails.prompt?.[0]?.tokens !== 1 ||
    richResponse.metadata.billingUsage.providerTokenDetails.completion?.[0]?.modality !== 'TEXT') {
  throw new Error('rich package boundary mismatch')
}
console.log('PACKED PUBLIC CONSUMER PASS: legacy types, rich capability admission, one request, safety omission and billing evidence')

for (const malformed of [
  { candidates: [{ finishReason: 'STOP', safetyRatings: [[]] }] },
  { candidates: [{ finishReason: 'STOP' }], promptFeedback: { safetyRatings: [[]] } },
  { candidates: [{ finishReason: 'STOP' }], promptFeedback: { safetyRatings: [{ blocked: true }] } },
]) {
  const adapter = google('synthetic', {
    createClient: () => ({
      models: { generateContent: async () => malformed },
    }),
  })
  try {
    await adapter.callWithMetadata(request)
    throw new Error('malformed or blocked prompt safety was admitted')
  } catch (error) {
    if (!isGenerationResponseError(error)) throw error
  }
}
console.log('PACKED SAFETY BOUNDARY PASS: malformed candidate/prompt ratings and explicit prompt blocking')

const previousFetch = globalThis.fetch
let httpCalls = 0
globalThis.fetch = async (input, init) => {
  httpCalls++
  if (String(input) !== 'https://generativelanguage.googleapis.com/v1beta/models/fixture:generateContent' ||
      init?.redirect !== 'manual' || new Headers(init.headers).get('x-goog-api-key') !== 'synthetic') {
    throw new Error('packed HTTP wire mismatch')
  }
  return Response.json({
    candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'SDK-free result' }] } }],
    usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 2 },
  })
}
try {
  const result = await google('synthetic').callWithMetadata(request)
  if (httpCalls !== 1 || result.content !== 'SDK-free result' || result.usage?.promptTokens !== 1) {
    throw new Error('packed SDK-free default transport mismatch')
  }
} finally {
  globalThis.fetch = previousFetch
}
console.log('PACKED SDK-FREE TRANSPORT PASS: default Google adapter, one fake HTTP request, no SDK installed')
