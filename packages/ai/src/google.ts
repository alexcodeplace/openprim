import {
  AIError,
  AuthError,
  assertGenerationCapabilities,
  assertUsageBoundary,
  GenerationControlError,
  GenerationResponseError,
  ModelListTruncatedError,
  type AIGenerationResponse,
  type AIResponse,
  FatalError,
  QuotaExhaustedError,
  RateLimitError,
  TransientError,
  type AIContentBlock,
  type AIMessage,
  type AIRequest,
  type ListModelsOptions,
  type ModelCapability,
  type ModelOption,
  type ModelOutput,
  type ProviderFailure,
  type ProviderFailureReason,
  providerDetailReasonOf,
  providerFailureOf,
  providerStatusOf,
} from './index.js'
import { isOutboundFetchError, outboundFetch, readBoundedBytes, type OutboundRequestInit } from '@openprim/util/outbound-fetch'
import { parseRetryAfter } from './retry.js'

export type GoogleGenAIClient = {
  models: {
    /** One page of the models endpoint (`models.list`). Optional for injected clients; without it listModels() rejects with unsupported_capability. */
    list?(params: { pageSize?: number; pageToken?: string }): Promise<unknown>
    generateContent(params: {
      model: string
      contents: unknown
      config?: {
        abortSignal?: AbortSignal
        systemInstruction?: string
        maxOutputTokens?: number
        temperature?: number
        responseMimeType?: 'application/json'
        stopSequences?: string[]
      }
    }): Promise<unknown>
  }
}

export type GoogleOptions = {
  createClient?: (apiKey: string) => GoogleGenAIClient
}

type GeminiUsageMetadata = {
  promptTokenCount?: number
  candidatesTokenCount?: number
  thoughtsTokenCount?: number
  totalTokenCount?: number
  cachedContentTokenCount?: number
  toolUsePromptTokenCount?: number
  promptTokensDetails?: Array<{ modality?: string; tokenCount?: number }>
  candidatesTokensDetails?: Array<{ modality?: string; tokenCount?: number }>
  cacheTokensDetails?: Array<{ modality?: string; tokenCount?: number }>
  toolUsePromptTokensDetails?: Array<{ modality?: string; tokenCount?: number }>
}

export type GeminiResponse = {
  text?: string
  usageMetadata?: GeminiUsageMetadata
  modelVersion?: string
  responseId?: string
  promptFeedback?: { blockReason?: string; safetyRatings?: Array<{ blocked?: boolean }> }
  candidates?: Array<{
    index?: number
    finishReason?: string
    safetyRatings?: Array<{ blocked?: boolean }>
    content?: { parts?: Array<{ text?: string; thought?: boolean }> }
  }>
}

export function extractGeminiSystem(messages: AIMessage[]): string | undefined {
  const systemParts = messages
    .filter((m) => m.role === 'system')
    .map((m) =>
      typeof m.content === 'string'
        ? m.content
        : m.content
            .filter((b): b is Extract<AIContentBlock, { type: 'text' }> => b.type === 'text')
            .map((b) => b.text)
            .join(''),
    )
  return systemParts.length > 0 ? systemParts.join('\n\n') : undefined
}

export function mapContentToGemini(
  content: string | AIContentBlock[],
): string | Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> {
  if (typeof content === 'string') return content
  return content.map((block) => {
    if (block.type === 'text') {
      return { text: block.text }
    }
    const img = block.image
    return {
      inlineData: {
        mimeType: img.mediaType,
        data: img.data,
      },
    }
  })
}

type GeminiPart = { text?: string; inlineData?: { mimeType: string; data: string } }

type GeminiContent = {
  role: 'user' | 'model'
  parts: GeminiPart[] | string
}

export function mapMessagesToGemini(messages: AIMessage[]): GeminiContent[] {
  return messages
    .filter((m) => m.role !== 'system')
    .map((message) => {
      const mapped = mapContentToGemini(message.content)
      const parts = typeof mapped === 'string' ? [{ text: mapped }] : mapped
      return {
        role: message.role === 'assistant' ? ('model' as const) : ('user' as const),
        parts,
      }
    })
}

function reportedString(value: unknown, provider: string): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || value.length === 0) throw new GenerationResponseError(provider, INVALID_RESPONSE)
  return value
}

export function mapGeminiResponseWithMetadata(body: GeminiResponse, provider: string, model: string): AIGenerationResponse {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new GenerationResponseError(provider, INVALID_RESPONSE)
  if (body.candidates !== undefined && !Array.isArray(body.candidates)) throw new GenerationResponseError(provider, INVALID_RESPONSE)
  if (body.usageMetadata !== undefined && (!body.usageMetadata || typeof body.usageMetadata !== 'object' || Array.isArray(body.usageMetadata))) {
    throw new GenerationResponseError(provider, INVALID_RESPONSE)
  }
  const candidates = Array.isArray(body.candidates) ? body.candidates : []
  const selected = candidates.length === 1 ? candidates[0] : undefined
  if (selected !== undefined && (!selected || typeof selected !== 'object' || Array.isArray(selected))) {
    throw new GenerationResponseError(provider, INVALID_RESPONSE)
  }
  if (body.promptFeedback !== undefined && (!body.promptFeedback || typeof body.promptFeedback !== 'object' || Array.isArray(body.promptFeedback) ||
      (body.promptFeedback.blockReason !== undefined && typeof body.promptFeedback.blockReason !== 'string'))) {
    throw new GenerationResponseError(provider, INVALID_RESPONSE)
  }
  const validateSafetyRatings = (ratings: unknown): void => {
    if (ratings !== undefined && (!Array.isArray(ratings) || ratings.some(rating =>
      !rating || typeof rating !== 'object' || Array.isArray(rating) ||
      (rating.blocked !== undefined && typeof rating.blocked !== 'boolean')))) {
      throw new GenerationResponseError(provider, INVALID_RESPONSE)
    }
  }
  validateSafetyRatings(body.promptFeedback?.safetyRatings)
  if (body.promptFeedback?.safetyRatings?.some(rating => rating.blocked === true)) {
    throw new GenerationResponseError(provider, { reason: 'blocked' })
  }
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) throw new GenerationResponseError(provider, INVALID_RESPONSE)
    validateSafetyRatings(candidate.safetyRatings)
  }
  const ratings = selected?.safetyRatings
  const ratingsKnown = Array.isArray(ratings) && ratings.length > 0 && ratings.every(rating =>
    rating && typeof rating === 'object' && typeof rating.blocked === 'boolean')
  const explicitlyBlocked = Array.isArray(ratings) && ratings.some(rating => rating?.blocked === true)
  const parts = selected?.content?.parts
  if (selected?.content !== undefined && (!selected.content || typeof selected.content !== 'object' || Array.isArray(selected.content))) {
    throw new GenerationResponseError(provider, INVALID_RESPONSE)
  }
  if (parts !== undefined && (!Array.isArray(parts) || parts.some(part =>
    !part || typeof part !== 'object' || Array.isArray(part) ||
    (part.text !== undefined && typeof part.text !== 'string') ||
    (part.thought !== undefined && typeof part.thought !== 'boolean')))) {
    throw new GenerationResponseError(provider, INVALID_RESPONSE)
  }
  const completeText = Array.isArray(parts) && parts.length > 0 &&
    parts.every(part => part && typeof part.text === 'string' && part.thought !== true &&
      Object.keys(part).every(key => ['text', 'thought', 'thoughtSignature'].includes(key)))
  const content = completeText ? parts.map(part => part.text).join('') : ''
  const promptTokens = body.usageMetadata?.promptTokenCount
  const completionTokens = body.usageMetadata?.candidatesTokenCount
  const usage = typeof promptTokens === 'number' && typeof completionTokens === 'number' &&
    Number.isSafeInteger(promptTokens) && promptTokens >= 0 &&
    Number.isSafeInteger(completionTokens) && completionTokens >= 0
      ? { promptTokens, completionTokens } : null
  const providerTokenCounts: AIGenerationResponse['metadata']['billingUsage']['providerTokenCounts'] = {}
  const usageFields = [
    ['promptTokenCount', 'promptTokens'],
    ['candidatesTokenCount', 'completionTokens'],
    ['thoughtsTokenCount', 'thoughtsTokens'],
    ['totalTokenCount', 'totalTokens'],
    ['cachedContentTokenCount', 'cachedContentTokens'],
    ['toolUsePromptTokenCount', 'toolUsePromptTokens'],
  ] as const
  for (const [providerField, normalizedField] of usageFields) {
    const count = body.usageMetadata?.[providerField]
    if (count !== undefined) {
      if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) throw new GenerationResponseError(provider, INVALID_RESPONSE)
      providerTokenCounts[normalizedField] = count
    }
  }
  const providerTokenDetails: AIGenerationResponse['metadata']['billingUsage']['providerTokenDetails'] = {}
  const detailFields = [
    ['promptTokensDetails', 'prompt'],
    ['candidatesTokensDetails', 'completion'],
    ['cacheTokensDetails', 'cachedContent'],
    ['toolUsePromptTokensDetails', 'toolUsePrompt'],
  ] as const
  for (const [providerField, normalizedField] of detailFields) {
    const details = body.usageMetadata?.[providerField]
    if (details === undefined) continue
    if (!Array.isArray(details) || details.length > 32) throw new GenerationResponseError(provider, INVALID_RESPONSE)
    providerTokenDetails[normalizedField] = details.map(detail => {
      if (!detail || typeof detail !== 'object' || Array.isArray(detail) ||
          (detail.modality !== undefined && (typeof detail.modality !== 'string' || detail.modality.length === 0 || detail.modality.length > 64)) ||
          (detail.tokenCount !== undefined && (typeof detail.tokenCount !== 'number' || !Number.isSafeInteger(detail.tokenCount) || detail.tokenCount < 0))) {
        throw new GenerationResponseError(provider, INVALID_RESPONSE)
      }
      return { modality: detail.modality ?? null, tokens: detail.tokenCount ?? null }
    })
  }
  return {
    content,
    model,
    provider,
    usage,
    finishReason: reportedString(selected?.finishReason, provider) ?? undefined,
    metadata: {
      candidateCount: candidates.length,
      selectedCandidateIndex: selected ? 0 : null,
      finishReason: reportedString(selected?.finishReason, provider),
      promptBlockReason: reportedString(body.promptFeedback?.blockReason, provider),
      candidateBlocked: selected ? explicitlyBlocked ? true : ratingsKnown ? false : null : null,
      candidateBlockMetadataStatus: ratingsKnown ? 'reported' : 'absent',
      providerModelVersion: reportedString(body.modelVersion, provider),
      responseId: reportedString(body.responseId, provider),
      usageStatus: usage === null ? 'unknown' : 'reported',
      billingUsage: { completeness: 'unknown', providerTokenCounts, providerTokenDetails },
    },
  }
}

function legacyResponse(response: AIGenerationResponse): AIResponse {
  if (response.usage === null) throw new FatalError('Google response usage is unknown', response.provider)
  assertUsageBoundary(response.usage)
  return { content: response.content, model: response.model, provider: response.provider,
    usage: response.usage, finishReason: response.finishReason }
}

export function mapGeminiResponse(body: GeminiResponse, provider: string, model: string): AIResponse {
  const response = mapGeminiResponseWithMetadata(body, provider, model)
  // Legacy SDK fixtures/consumers expose text without candidate metadata.
  return legacyResponse({ ...response, content: body.text?.trim() ?? response.content })
}

/** Google's message for a key it does not know (HTTP 400): reason API_KEY_INVALID, "API key not valid. Please pass a valid API key." */
const INVALID_KEY = /API_KEY_INVALID|API key not valid/i
/**
 * Google's wording of a billing failure: prepaid credits used up ("Your prepayment credits are depleted"). On a 400 or 403 also
 * billing not enabled ("Please enable billing on your project"). Never the bare word "billing": Google's quota answer (429) says
 * "please check your plan and billing details".
 */
const CREDITS_WORDS = /prepay|prepaid|credits? (?:are |is |have been )?(?:depleted|exhausted|used up)/i
const BILLING_OFF_WORDS = /enable billing|billing (?:is )?(?:not enabled|disabled)|billing account/i
/** ErrorInfo reasons that say the key may not call this API: the API is not enabled for its project, or the key is restricted. */
const ACCESS_REASONS = /^(?:SERVICE_DISABLED|API_KEY_[A-Z_]*BLOCKED|CONSUMER_INVALID|ACCESS_TOKEN_SCOPE_INSUFFICIENT)$/
/** Finish or prompt block reasons that mean the safety filters (or a policy) stopped the reply. */
const BLOCK_REASONS = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION', 'IMAGE_SAFETY'])
const INVALID_RESPONSE: ProviderFailure = Object.freeze({ reason: 'invalid_response' })

/** Why Google refused a call, from its HTTP status, status word, ErrorInfo reasons and message. */
function googleReason(httpStatus: number | undefined, status: string | undefined, reasons: readonly string[], message: string): ProviderFailureReason {
  if (httpStatus === 401) return 'key_invalid'
  if (httpStatus === 400 && (reasons.includes('API_KEY_INVALID') || INVALID_KEY.test(message))) return 'key_invalid'
  if (httpStatus === 403 && /leaked/i.test(message)) return 'key_invalid'
  if (reasons.some(reason => ACCESS_REASONS.test(reason))) return 'permission_denied'
  if (httpStatus === 402 || ((httpStatus === 400 || httpStatus === 403 || httpStatus === 429) && CREDITS_WORDS.test(message))) return 'billing'
  if (reasons.includes('BILLING_DISABLED') || ((httpStatus === 400 || httpStatus === 403) && BILLING_OFF_WORDS.test(message))) return 'billing'
  if (httpStatus === 403) return 'permission_denied'
  if (httpStatus === 429) return status === 'RESOURCE_EXHAUSTED' || /RESOURCE_EXHAUSTED|quota/i.test(message) ? 'quota' : 'rate_limit'
  if (httpStatus === 404) return 'model_not_found'
  if (httpStatus !== undefined && httpStatus >= 500) return 'unavailable'
  if (httpStatus !== undefined && httpStatus >= 400) return 'bad_request'
  return 'unknown'
}

/** The typed error for a failure: the class follows the HTTP status as before (the reason is the new, finer part). */
function googleErrorOf(httpStatus: number | undefined, failure: ProviderFailure, message: string, provider: string): AIError {
  if (failure.reason === 'key_invalid' || httpStatus === 401 || httpStatus === 403) return new AuthError(message, provider, undefined, failure)
  if (httpStatus === 429) {
    return failure.reason === 'quota' || failure.reason === 'billing'
      ? new QuotaExhaustedError(message, provider, undefined, failure)
      : new RateLimitError(message, provider, undefined, failure)
  }
  if (httpStatus !== undefined && httpStatus >= 500) return new TransientError(message, provider, undefined, failure)
  return new FatalError(message, provider, undefined, failure)
}

/** The most wait a retry delay may say (ms): a longer one is read as none. */
const MAX_RETRY_DELAY_MS = 2_147_483_647
/** RetryInfo's `retryDelay`, a protobuf Duration in JSON ("34s", "0.5s", "1.000340s"), in ms; undefined when it is not one. */
function retryInfoDelayMs(details: unknown): number | undefined {
  if (!Array.isArray(details)) return undefined
  for (const detail of details) {
    if (!detail || typeof detail !== 'object') continue
    const { '@type': type, retryDelay } = detail as { '@type'?: unknown; retryDelay?: unknown }
    if (typeof type !== 'string' || !type.endsWith('google.rpc.RetryInfo') || typeof retryDelay !== 'string') continue
    const seconds = /^(\d{1,10}(?:\.\d{1,9})?)s$/.exec(retryDelay)?.[1]
    const ms = seconds === undefined ? NaN : Math.ceil(Number(seconds) * 1_000)
    return Number.isFinite(ms) && ms >= 0 && ms <= MAX_RETRY_DELAY_MS ? ms : undefined
  }
  return undefined
}

/**
 * The typed error for Google's error answer (its `error` object: `code`, `status`, `message`, `details[].reason`), with the
 * failure it carries: only closed values (providerFailureOf). Google's message is read to tell the reason, never kept: it can
 * repeat the prompt. Never the key. The wait Google asked for (its RetryInfo detail, else the answer's Retry-After header) is
 * the failure's `retryAfterMs`.
 */
function googleAnswerError(httpStatus: number | undefined, error: unknown, retryAfterHeader?: string | null): AIError {
  const record = error && typeof error === 'object' && !Array.isArray(error) ? error as Record<string, unknown> : {}
  const status = providerStatusOf(record.status)
  const message = typeof record.message === 'string' ? record.message : ''
  const reasons = Array.isArray(record.details)
    ? record.details.flatMap((detail: unknown) => {
      const reason = detail && typeof detail === 'object' ? (detail as { reason?: unknown }).reason : undefined
      return typeof reason === 'string' && /^[A-Z0-9_]{1,64}$/.test(reason) ? [reason] : []
    })
    : []
  // The first ErrorInfo reason of the closed list, else OTHER when Google gave one that is not on it.
  const detailReason = reasons.map(providerDetailReasonOf).find(reason => reason !== 'OTHER') ?? providerDetailReasonOf(reasons[0])
  const retryAfterMs = retryInfoDelayMs(record.details) ?? parseRetryAfter(retryAfterHeader)
  const failure: ProviderFailure = {
    reason: googleReason(httpStatus, status, reasons, message),
    ...(httpStatus === undefined ? {} : { httpStatus }),
    ...(status === undefined ? {} : { status }),
    ...(detailReason === undefined ? {} : { detailReason }),
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  }
  return googleErrorOf(httpStatus, failure, SAFE_FAILURE, 'google')
}

export function classifyGoogleError(status: number | undefined, message: string, provider: string, retryAfterMs?: number) {
  const failure: ProviderFailure = {
    reason: googleReason(status, undefined, [], message),
    ...(status === undefined ? {} : { httpStatus: status }),
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  }
  return googleErrorOf(status, failure, message, provider)
}

function mapSdkError(err: unknown, provider: string): never {
  const record = err && typeof err === 'object' ? err as Record<string, unknown> : {}
  const status = typeof record.status === 'number' ? record.status : undefined
  const code = record.code
  const msg = typeof record.message === 'string' ? record.message : ''
  if (code === 'ECONNRESET' || code === 'ECONNREFUSED' || code === 'ETIMEDOUT' || code === 'ENOTFOUND' || code === 'EAI_AGAIN') throw new TransientError(SAFE_FAILURE, provider, undefined, { reason: 'network' })
  // The SDK's message is often Google's error answer as JSON: read it as the REST path reads its body.
  let answer: unknown = { message: msg }
  try {
    const parsed: unknown = msg.trimStart().startsWith('{') ? JSON.parse(msg) : undefined
    if (parsed && typeof parsed === 'object' && 'error' in parsed) answer = (parsed as { error: unknown }).error
  } catch { /* not JSON: the message is the text */ }
  throw googleAnswerError(status, answer)
}

/** Re-throws an error of the adapter's own call with the safe message and its failure (never an injected client's text). */
function rethrowSafe(err: unknown): never {
  if (err instanceof GenerationControlError || err instanceof GenerationResponseError || err instanceof ModelListTruncatedError) throw err
  const failure = err instanceof AIError ? providerFailureOf(err.failure) : undefined
  if (err instanceof QuotaExhaustedError) throw new QuotaExhaustedError(SAFE_FAILURE, 'google', undefined, failure)
  if (err instanceof RateLimitError) throw new RateLimitError(SAFE_FAILURE, 'google', undefined, failure)
  if (err instanceof AuthError) throw new AuthError(SAFE_FAILURE, 'google', undefined, failure)
  if (err instanceof TransientError) throw new TransientError(SAFE_FAILURE, 'google', undefined, failure)
  if (err instanceof FatalError && failure !== undefined) throw new FatalError(SAFE_FAILURE, 'google', undefined, failure)
  return mapSdkError(err, 'google')
}

const GOOGLE_ORIGIN = 'https://generativelanguage.googleapis.com/v1beta/models/'
const GOOGLE_MODELS = 'https://generativelanguage.googleapis.com/v1beta/models'
/** Pages of `models.list` read at most, so a provider that keeps answering a next page can't hold the caller. */
const MAX_MODEL_PAGES = 20
const MODEL_PAGE_SIZE = 1000
const MODEL_NAME = /^models\/([A-Za-z0-9][A-Za-z0-9._-]{0,199})$/
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024
const SAFE_FAILURE = 'Google generation request failed'

async function readGoogleJson(response: Response, signal?: AbortSignal): Promise<unknown> {
  const bytes = await readBoundedBytes(response, { maxBytes: MAX_RESPONSE_BYTES, signal })
  const body: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new GenerationResponseError('google', INVALID_RESPONSE)
  }
  return body
}

/** Google's answer to a key it does not know: HTTP 400 with reason API_KEY_INVALID, or the message "API key not valid". */
function isInvalidKeyAnswer(status: number | undefined, error: unknown): boolean {
  if (status !== 400 || !error || typeof error !== 'object') return false
  const { details, message } = error as { details?: unknown; message?: unknown }
  return (Array.isArray(details) && details.some(detail =>
    detail !== null && typeof detail === 'object' && (detail as { reason?: unknown }).reason === 'API_KEY_INVALID')) ||
    (typeof message === 'string' && INVALID_KEY.test(message))
}


/**
 * One request to Google through @openprim/util/outbound-fetch: `redirect: 'manual'` (Workers refuse `'error'`), a redirect
 * answer is a FatalError and is never followed with the key, a request that can not be sent is one too, and any other transport
 * failure is a TransientError.
 */
async function googleFetch(url: string, init: OutboundRequestInit, signal?: AbortSignal): Promise<Response> {
  try {
    return await outboundFetch(url, init, { signal })
  } catch (error) {
    if (isOutboundFetchError(error) && error.code === 'redirect') throw new FatalError(SAFE_FAILURE, 'google', undefined, { reason: 'unknown' })
    if (isOutboundFetchError(error) && error.code === 'invalid_request') throw new FatalError(SAFE_FAILURE, 'google', undefined, { reason: 'bad_request' })
    throw new TransientError(SAFE_FAILURE, 'google', undefined, { reason: 'network' })
  }
}

async function googleJsonOrThrow(response: Response, signal?: AbortSignal): Promise<unknown> {
  let parsed: unknown
  try {
    parsed = await readGoogleJson(response, signal)
  } catch (error) {
    if (!response.ok) throw classifyGoogleError(response.status, SAFE_FAILURE, 'google', parseRetryAfter(response.headers.get('retry-after')))
    if (isOutboundFetchError(error) && error.code === 'network') throw new TransientError(SAFE_FAILURE, 'google', undefined, { reason: 'network' })
    throw new GenerationResponseError('google', INVALID_RESPONSE)
  }
  if (!response.ok) {
    const error = (parsed as { error?: unknown }).error
    // A key Google does not know is refused whatever else the answer says (its ErrorInfo reason or its message).
    if (isInvalidKeyAnswer(response.status, error)) {
      const typed = googleAnswerError(response.status, error, response.headers.get('retry-after'))
      throw typed instanceof AuthError ? typed : new AuthError(SAFE_FAILURE, 'google', undefined, { ...typed.failure!, reason: 'key_invalid' })
    }
    throw googleAnswerError(response.status, error, response.headers.get('retry-after'))
  }
  return parsed
}

async function createGoogleClient(creds: GoogleOptions & { apiKey: string }): Promise<GoogleGenAIClient> {
  if (creds.createClient) return creds.createClient(creds.apiKey)
  if (typeof creds.apiKey !== 'string' || !/^[!-~]{1,8192}$/.test(creds.apiKey)) {
    throw new AuthError(SAFE_FAILURE, 'google')
  }
  return {
    models: {
      async list({ pageSize, pageToken }) {
        const query = new URLSearchParams()
        if (pageSize !== undefined) query.set('pageSize', String(pageSize))
        if (pageToken !== undefined) query.set('pageToken', pageToken)
        const response = await googleFetch(GOOGLE_MODELS + (query.size > 0 ? '?' + query.toString() : ''), {
          method: 'GET',
          headers: { 'x-goog-api-key': creds.apiKey },
        })
        return googleJsonOrThrow(response)
      },
      async generateContent({ model, contents, config }) {
        const leaf = model.startsWith('models/') ? model.slice(7) : model
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(leaf)) {
          throw new FatalError('Invalid Google model selector', 'google')
        }
        const generationConfig = {
          ...(config?.responseMimeType !== undefined ? { responseMimeType: config.responseMimeType } : {}),
          ...(config?.maxOutputTokens !== undefined ? { maxOutputTokens: config.maxOutputTokens } : {}),
          ...(config?.temperature !== undefined ? { temperature: config.temperature } : {}),
          ...(config?.stopSequences !== undefined ? { stopSequences: config.stopSequences } : {}),
        }
        const body = JSON.stringify({
          contents,
          ...(config?.systemInstruction ? { systemInstruction: { parts: [{ text: config.systemInstruction }] } } : {}),
          ...(Object.keys(generationConfig).length ? { generationConfig } : {}),
        })
        config?.abortSignal?.throwIfAborted()
        const response = await googleFetch(GOOGLE_ORIGIN + leaf + ':generateContent', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': creds.apiKey },
          body,
        }, config?.abortSignal)
        return googleJsonOrThrow(response, config?.abortSignal)
      },
    },
  }
}

/** A model as `classifyGoogleModel` reads it: its id (without `models/`), and its display name and description when known. */
export type GoogleModelFacts = { id: string; displayName?: string; description?: string }

/** The words of a name, lower case: split on everything that is not a letter or a digit. */
const words = (value: string | undefined): string[] => (value ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
const hasPair = (list: string[], first: string, second: string): boolean => list.some((word, index) => word === first && list[index + 1] === second)

/** Words (or families) in the id or display name that mark a model's output. */
const AUDIO_WORDS = ['tts', 'audio', 'live', 'speech', 'lyria', 'music']
const IMAGE_WORDS = ['image', 'imagen']
const OTHER_WORDS = ['robotics', 'video', 'veo', 'omni', 'genie', 'embedding', 'transcribe', 'decision']
/** Description phrases that name what a model outputs (a description that says what it accepts, such as images, is not one). */
const AUDIO_DESCRIPTION = /\btext[- ]to[- ]speech\b|\bnative audio\b/i
const IMAGE_DESCRIPTION = /\bimage (?:generation|editing|preview)\b|\bgenerat(?:es|ing|e) images?\b/i
const OTHER_DESCRIPTION = /\bvideo generation\b/i
/** Families whose models output text unless a word above says otherwise, and description phrases that name text output. */
const TEXT_FAMILIES = ['gemini', 'gemma', 'learnlm']
const TEXT_DESCRIPTION = /\btext generation\b|\bgenerates? text\b|\blarge language model\b/i
/** How much of a description is read, by the list and by classifyGoogleModel alike. */
const MAX_DESCRIPTION_CHARS = 2000

function outputOf(names: string[], description: string | undefined): ModelOutput {
  if (AUDIO_WORDS.some((word) => names.includes(word))) return 'audio'
  if (IMAGE_WORDS.some((word) => names.includes(word)) || hasPair(names, 'nano', 'banana')) return 'image'
  if (OTHER_WORDS.some((word) => names.includes(word)) || hasPair(names, 'computer', 'use') || hasPair(names, 'deep', 'research')) return 'other'
  if (description !== undefined) {
    if (AUDIO_DESCRIPTION.test(description)) return 'audio'
    if (IMAGE_DESCRIPTION.test(description)) return 'image'
    if (OTHER_DESCRIPTION.test(description)) return 'other'
  }
  if (TEXT_FAMILIES.some((word) => names.includes(word))) return 'text'
  if (description !== undefined && TEXT_DESCRIPTION.test(description)) return 'text'
  return 'unknown'
}

/**
 * What a Google model outputs and whether it accepts a system instruction, best effort: `models.list` has no output-modality
 * field, so this reads the id and display name as words, and the first 2000 characters of the description only for phrases
 * that name an output. `tts`, `audio` (`native-audio`), `live`, `speech`, `lyria` or `music` → audio; `image`
 * (`image-generation`), `imagen` or `nano-banana` → image; `robotics`, `computer-use`, `video`, `veo`, `omni`, `genie`,
 * `embedding`, `transcribe`, `decision` or `deep-research` → other; then the `gemini`, `gemma` or `learnlm` family, or a
 * description naming text output → text; no evidence → unknown. System instruction: `'no'` for the Gemma family, `'yes'` for a
 * Gemini or LearnLM text model, `'unknown'` otherwise. A strict match excludes unknown.
 */
export function classifyGoogleModel(model: GoogleModelFacts): { output: ModelOutput; systemInstruction: ModelCapability } {
  const names = [...words(model.id), ...words(model.displayName)]
  const output = outputOf(names, model.description?.slice(0, MAX_DESCRIPTION_CHARS))
  const systemInstruction: ModelCapability = names.includes('gemma') ? 'no'
    : output === 'text' && (names.includes('gemini') || names.includes('learnlm')) ? 'yes' : 'unknown'
  return { output, systemInstruction }
}

const stringOf = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)

/** One entry of `models.list` as a ModelOption, or null when it can't generate text or its name is not a model's. */
function modelOptionOf(entry: unknown): ModelOption | null {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null
  const { name, displayName, description, supportedGenerationMethods } = entry as Record<string, unknown>
  if (typeof name !== 'string') return null
  const id = MODEL_NAME.exec(name)?.[1]
  if (id === undefined) return null
  if (!Array.isArray(supportedGenerationMethods) || !supportedGenerationMethods.includes('generateContent')) return null
  const label = typeof displayName === 'string' && displayName.trim() !== '' && displayName.length <= 200 ? displayName.trim() : id
  const { output, systemInstruction } = classifyGoogleModel({ id, displayName: stringOf(displayName), description: stringOf(description) })
  return { id, label, capabilities: { generate: true }, output, systemInstruction }
}

/** Whether a model passes listModels' filters. */
const passes = (model: ModelOption, options: ListModelsOptions | undefined): boolean =>
  (options?.output === undefined || model.output === options.output) &&
  (options?.systemInstruction === undefined || model.systemInstruction === options.systemInstruction)

export function google(apiKey: string, options: GoogleOptions = {}) {
  // A client of your own may need no key.
  if (typeof apiKey !== 'string' || (!apiKey.trim() && !options.createClient)) throw new TypeError('google needs your API key as text')
  const creds = { ...options, apiKey }
  const capabilities = { provider: 'google', supportsCancellation: true, supportsDeadline: true, supportsJsonOutput: true }
  async function callInternal(req: AIRequest, legacy: boolean): Promise<AIGenerationResponse> {
    assertGenerationCapabilities(capabilities, req)
    const controller = new AbortController()
    let timeout: ReturnType<typeof setTimeout> | undefined
    let rejectControl: ((error: GenerationControlError) => void) | undefined
    const interrupted = new Promise<never>((_, reject) => { rejectControl = reject })
    const cancel = () => {
      controller.abort()
      rejectControl!(new GenerationControlError(req.signal?.aborted ? 'canceled' : 'deadline_exceeded', 'google'))
    }
    req.signal?.addEventListener('abort', cancel, { once: true })
    // Clamp timers instead of allowing the runtime's >2^31 timeout overflow.
    const armDeadline = () => {
      const remaining = req.deadlineMs! - Date.now()
      if (remaining <= 0) cancel()
      else timeout = setTimeout(armDeadline, Math.min(remaining, 2_147_483_647))
    }
    if (req.deadlineMs !== undefined) armDeadline()
    try {
      const operation = async () => {
        const client = await createGoogleClient(creds)
        assertGenerationCapabilities(capabilities, req)
        const system = extractGeminiSystem(req.messages)
        const raw = await client.models.generateContent({
          model: req.model,
          contents: mapMessagesToGemini(req.messages),
          config: {
            abortSignal: controller.signal,
            ...(req.responseFormat === 'json' ? { responseMimeType: 'application/json' as const } : {}),
            ...(system ? { systemInstruction: system } : {}),
            ...(req.maxTokens !== undefined ? { maxOutputTokens: req.maxTokens } : {}),
            ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
            ...(req.stop !== undefined ? { stopSequences: Array.isArray(req.stop) ? req.stop : [req.stop] } : {}),
          },
        })
        assertGenerationCapabilities(capabilities, req)
        const response = mapGeminiResponseWithMetadata(raw as GeminiResponse, 'google', req.model)
        const result = legacy ? { ...response, content: (raw as GeminiResponse).text?.trim() ?? response.content.trim() } : response
        // The text call has no metadata to say a reply was blocked: a blocked reply with no text is an error that says so.
        const block = response.metadata.promptBlockReason ?? (response.metadata.finishReason !== null && BLOCK_REASONS.has(response.metadata.finishReason) ? response.metadata.finishReason : null)
        if (legacy && result.content === '' && (block !== null || response.metadata.candidateBlocked === true)) {
          throw new GenerationResponseError('google', { reason: 'blocked', ...(providerStatusOf(block) === undefined ? {} : { status: providerStatusOf(block)! }) })
        }
        if (req.responseFormat === 'json' && response.metadata.candidateCount === 1 &&
            response.metadata.finishReason === 'STOP' && !response.metadata.promptBlockReason &&
            response.metadata.candidateBlocked !== true) {
          try { JSON.parse(result.content) } catch { throw new GenerationResponseError('google', { reason: 'invalid_json' }) }
        }
        return result
      }
      const result = await Promise.race([operation(), interrupted])
      assertGenerationCapabilities(capabilities, req)
      return result
    } catch (err) {
      return rethrowSafe(err)
    } finally {
      if (timeout !== undefined) clearTimeout(timeout)
      req.signal?.removeEventListener('abort', cancel)
    }
  }
  /**
   * The models this key may use for text generation (`models.list`, every page, those whose supportedGenerationMethods
   * include generateContent), by id without the `models/` prefix, labelled with their display name. Errors are typed as
   * for generation (AuthError for a refused or malformed key, QuotaExhaustedError, RateLimitError, TransientError for 5xx or
   * network failures, FatalError for other refusals); a malformed page is a GenerationResponseError. At most MAX_MODEL_PAGES
   * pages are read: when the last still names a next page, ModelListTruncatedError, never a partial list. An injected client
   * without `models.list` rejects with GenerationControlError('unsupported_capability'). Each model carries `output` and
   * `systemInstruction` (classifyGoogleModel); `options` keeps only the models whose fields equal the ones given, after the
   * whole list is read and deduplicated.
   */
  async function listModels(options?: ListModelsOptions): Promise<ModelOption[]> {
    try {
      const client = await createGoogleClient(creds)
      const list = client.models.list?.bind(client.models)
      if (list === undefined) throw new GenerationControlError('unsupported_capability', 'google')
      const models = new Map<string, ModelOption>()
      let pageToken: string | undefined
      for (let page = 0; page < MAX_MODEL_PAGES; page++) {
        const body = await list({ pageSize: MODEL_PAGE_SIZE, ...(pageToken === undefined ? {} : { pageToken }) })
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new GenerationResponseError('google', INVALID_RESPONSE)
        const { models: entries, nextPageToken } = body as { models?: unknown; nextPageToken?: unknown }
        if (entries !== undefined && !Array.isArray(entries)) throw new GenerationResponseError('google', INVALID_RESPONSE)
        for (const entry of entries ?? []) {
          const option = modelOptionOf(entry)
          if (option !== null && !models.has(option.id)) models.set(option.id, option)
        }
        // Only an absent or empty token ends the list; any other non-string token is a malformed page, never the end.
        if (nextPageToken === undefined || nextPageToken === '') return [...models.values()].filter((model) => passes(model, options))
        if (typeof nextPageToken !== 'string') throw new GenerationResponseError('google', INVALID_RESPONSE)
        pageToken = nextPageToken
      }
      // The cap was reached with a next page still named: the list is not complete, so it is not returned.
      throw new ModelListTruncatedError(MAX_MODEL_PAGES, 'google')
    } catch (err) {
      return rethrowSafe(err)
    }
  }
  return {
    ...capabilities,
    supportsImage: true,
    listModels,
    callWithMetadata(req: AIRequest): Promise<AIGenerationResponse> { return callInternal(req, false) },
    async call(req: AIRequest): Promise<AIResponse> {
      return legacyResponse(await callInternal(req, true))
    },
  }
}
