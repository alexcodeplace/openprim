import type { EvaluationCapabilities } from './evaluation.js'

/** Provider-agnostic content block — normalized across adapters. */
export type AIContentBlock =
  | { type: 'text'; text: string }
  | {
      type: 'image'
      image: {
        mediaType: string
        data: string
      }
    }

export type AIMessage = {
  role: 'system' | 'user' | 'assistant'
  content: string | AIContentBlock[]
}

export type AIRequest = {
  model: string
  messages: AIMessage[]
  maxTokens?: number
  temperature?: number
  stop?: string | string[]
  stream?: boolean
  /** Opt-in JSON text; the host still validates its schema and meaning. */
  responseFormat?: 'json'
  /**
   * Optional idempotency key. Adapters SHOULD forward it to the provider's
   * idempotency header (e.g. `Idempotency-Key`) when the provider supports it,
   * to deduplicate retried calls after a timeout-driven fallback. Adapters that
   * do not support the header may ignore it.
   */
  idempotencyKey?: string
  /** Client-side cancellation; does not guarantee provider-side cancellation or billing release. */
  signal?: AbortSignal
  /** Absolute Unix epoch milliseconds; adapter must reject expired/late results. */
  deadlineMs?: number
}

/** Raw token usage only — cost/accounting is host-domain. */
export type AIUsage = {
  promptTokens: number
  completionTokens: number
}

export type AIResponse = {
  content: string
  model: string
  provider: string
  usage: AIUsage
  finishReason?: string
}

export type AIGenerationMetadata = {
  candidateCount: number
  selectedCandidateIndex: number | null
  finishReason: string | null
  promptBlockReason: string | null
  candidateBlocked: boolean | null
  candidateBlockMetadataStatus: 'absent' | 'reported' | 'malformed'
  providerModelVersion: string | null
  responseId: string | null
  usageStatus: 'reported' | 'unknown'
  /** Raw provider billing evidence; host pricing completeness is never inferred here. */
  billingUsage: {
    completeness: 'unknown'
    providerTokenCounts: Partial<Record<
      'promptTokens' | 'completionTokens' | 'thoughtsTokens' | 'totalTokens' | 'cachedContentTokens' | 'toolUsePromptTokens',
      number
    >>
    providerTokenDetails: Partial<Record<
      'prompt' | 'completion' | 'cachedContent' | 'toolUsePrompt',
      Array<{ modality: string | null; tokens: number | null }>
    >>
  }
}

/** Opt-in truthful generation result; model remains the configured selector. */
export type AIGenerationResponse = Omit<AIResponse, 'usage'> & {
  usage: AIUsage | null
  metadata: AIGenerationMetadata
}

/**
 * What a model answers with: text, images, audio (speech, music or a live audio session), something else (video, robot or UI
 * actions, embeddings, transcripts of speech, decisions), or unknown (no evidence either way). Its text-output capability is
 * known-yes for `'text'`, known-no for `'image'`, `'audio'` and `'other'`, and unknown for `'unknown'`.
 */
export type ModelOutput = 'text' | 'image' | 'audio' | 'other' | 'unknown'

/** A capability as an adapter knows it: known-yes, known-no, or unknown (no evidence either way). */
export type ModelCapability = 'yes' | 'no' | 'unknown'

export type ModelOption = {
  id: string
  label: string
  /** Missing metadata never authorizes evaluation. */
  capabilities?: { generate?: boolean; evaluate?: EvaluationCapabilities }
  /** What the model outputs, best effort (the Google adapter always sets it, `'unknown'` without evidence); absent: not classified. */
  output?: ModelOutput
  /** Whether the model accepts a system instruction, best effort (Google: `'no'` for Gemma, `'yes'` for Gemini text models, else `'unknown'`). */
  systemInstruction?: ModelCapability
}

/**
 * Filters for `listModels`: each field given keeps only the models whose field equals it. The strict match
 * `{ output: 'text', systemInstruction: 'yes' }` keeps only models known to output text and known to take a system instruction;
 * a model unknown on either count is excluded. No field: every model, as without options.
 */
export type ListModelsOptions = {
  output?: ModelOutput
  systemInstruction?: ModelCapability
}

export type AIAdapter = {
  provider: string
  call(req: AIRequest): Promise<AIResponse>
  callWithMetadata?(req: AIRequest): Promise<AIGenerationResponse>
  supportsCancellation?: boolean
  supportsDeadline?: boolean
  supportsJsonOutput?: boolean
  stream?(req: AIRequest): ReadableStream<string>
  listModels?(options?: ListModelsOptions): Promise<ModelOption[]>
  /**
   * Capability flag — true when this adapter maps image content blocks
   * (`AIContentBlock` image variant) to the provider's vision wire shape.
   * Optional (same family as `stream?`/`listModels?`); additive to the seam,
   * not a `usage`/cost change. Lets a consumer route image requests safely.
   */
  supportsImage?: boolean
}

/**
 * Why a provider call failed, in a closed set a host can turn into words for a person: the key is not valid, the key may not
 * use this API (not enabled, or restricted), billing (prepaid credits used up, billing off), a usage quota used up, too many
 * requests now, the model is not there, the reply was blocked by the safety filters, empty, cut at the output limit, not the
 * JSON asked for, or unreadable, no answer within the deadline, the provider unreachable or down, another refusal, or unknown.
 */
export const PROVIDER_FAILURE_REASONS = [
  'key_invalid', 'permission_denied', 'billing', 'quota', 'rate_limit', 'model_not_found',
  'blocked', 'empty', 'truncated', 'invalid_json', 'invalid_response',
  'timeout', 'network', 'unavailable', 'bad_request', 'unknown',
] as const
export type ProviderFailureReason = (typeof PROVIDER_FAILURE_REASONS)[number]

/**
 * The provider status words a failure may carry: Google's `error.status` (the google.rpc.Code names), and the finish or block
 * reasons that say a reply was blocked or cut. Any other word is left out, so a status can never be text from the request.
 */
export const PROVIDER_STATUSES = [
  'CANCELLED', 'UNKNOWN', 'INVALID_ARGUMENT', 'DEADLINE_EXCEEDED', 'NOT_FOUND', 'ALREADY_EXISTS', 'PERMISSION_DENIED',
  'UNAUTHENTICATED', 'RESOURCE_EXHAUSTED', 'FAILED_PRECONDITION', 'ABORTED', 'OUT_OF_RANGE', 'UNIMPLEMENTED', 'INTERNAL',
  'UNAVAILABLE', 'DATA_LOSS',
  'SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION', 'IMAGE_SAFETY', 'CONTENT_FILTER', 'REFUSAL', 'OTHER',
  'MAX_TOKENS', 'LENGTH',
] as const
export type ProviderStatus = (typeof PROVIDER_STATUSES)[number]

/**
 * The machine reasons a failure may carry: Google's `ErrorInfo` reasons (the google.api.ErrorReason names). A reason the
 * provider gave that is not one of them is `OTHER`, so a reason can never be text from the request.
 */
export const PROVIDER_DETAIL_REASONS = [
  'API_KEY_INVALID', 'API_KEY_SERVICE_BLOCKED', 'API_KEY_HTTP_REFERRER_BLOCKED', 'API_KEY_IP_ADDRESS_BLOCKED',
  'API_KEY_ANDROID_APP_BLOCKED', 'API_KEY_IOS_APP_BLOCKED', 'SERVICE_DISABLED', 'BILLING_DISABLED', 'RATE_LIMIT_EXCEEDED',
  'RESOURCE_QUOTA_EXCEEDED', 'LOCATION_TAX_POLICY_VIOLATED', 'USER_PROJECT_DENIED', 'CONSUMER_SUSPENDED', 'CONSUMER_INVALID',
  'SECURITY_POLICY_VIOLATED', 'ACCESS_TOKEN_EXPIRED', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT', 'ACCOUNT_STATE_INVALID',
  'ACCESS_TOKEN_TYPE_UNSUPPORTED', 'CREDENTIALS_MISSING', 'RESOURCE_PROJECT_INVALID', 'SESSION_COOKIE_INVALID',
  'USER_BLOCKED_BY_ADMIN', 'RESOURCE_USAGE_RESTRICTION_VIOLATED', 'SYSTEM_PARAMETER_UNSUPPORTED', 'ORG_RESTRICTION_VIOLATION',
  'ORG_RESTRICTION_HEADER_INVALID', 'SERVICE_NOT_VISIBLE', 'GCP_SUSPENDED', 'LOCATION_POLICY_VIOLATED', 'MISSING_ORIGIN',
  'OVERLOADED_CREDENTIALS',
  'OTHER',
] as const
export type ProviderDetailReason = (typeof PROVIDER_DETAIL_REASONS)[number]

const FAILURE_REASON_SET: ReadonlySet<string> = new Set(PROVIDER_FAILURE_REASONS)
const STATUS_SET: ReadonlySet<string> = new Set(PROVIDER_STATUSES)
const DETAIL_REASON_SET: ReadonlySet<string> = new Set(PROVIDER_DETAIL_REASONS)

/** A status word as a failure may carry it: one of PROVIDER_STATUSES, else undefined. */
export function providerStatusOf(value: unknown): ProviderStatus | undefined {
  return typeof value === 'string' && STATUS_SET.has(value) ? value as ProviderStatus : undefined
}

/** A machine reason as a failure may carry it: one of PROVIDER_DETAIL_REASONS, `OTHER` for any other string, else undefined. */
export function providerDetailReasonOf(value: unknown): ProviderDetailReason | undefined {
  if (typeof value !== 'string' || value === '') return undefined
  return DETAIL_REASON_SET.has(value) ? value as ProviderDetailReason : 'OTHER'
}

/**
 * Why a provider call failed, made only of closed values a host may show a person or keep: the reason, the HTTP status, the
 * provider's status word (PROVIDER_STATUSES), its machine reason (PROVIDER_DETAIL_REASONS) and the wait it asked for. Never the provider's own
 * message: it can repeat the request (the prompt, the text sent), so no failure carries it. Never the key. A field is absent
 * when not known.
 */
export type ProviderFailure = {
  reason: ProviderFailureReason
  httpStatus?: number
  status?: ProviderStatus
  detailReason?: ProviderDetailReason
  /**
   * How long the provider asked to wait before trying again (ms): Google's RetryInfo `retryDelay`, else a Retry-After header.
   * Absent when it said nothing. A host's retry honours it only when it is short (callWithRetry, isTransientFailure).
   */
  retryAfterMs?: number
}

/**
 * A failure as an error keeps it: only the fields above, each one of its allowed values (an unknown reason is `unknown`, an
 * unknown machine reason `OTHER`, an unknown status word, an HTTP status outside 100-599 or a wait that is not a number of
 * ms is left out). Every other field,
 * such as a message an injected client put there, is dropped. Undefined for anything that is not an object.
 */
export function providerFailureOf(value: unknown): ProviderFailure | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const { reason, httpStatus, status, detailReason, retryAfterMs } = value as Record<string, unknown>
  const safeStatus = providerStatusOf(status)
  const safeDetail = providerDetailReasonOf(detailReason)
  return {
    reason: typeof reason === 'string' && FAILURE_REASON_SET.has(reason) ? reason as ProviderFailureReason : 'unknown',
    ...(typeof httpStatus === 'number' && Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599 ? { httpStatus } : {}),
    ...(safeStatus === undefined ? {} : { status: safeStatus }),
    ...(safeDetail === undefined ? {} : { detailReason: safeDetail }),
    ...(typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs >= 0 ? { retryAfterMs: Math.ceil(retryAfterMs) } : {}),
  }
}

export abstract class AIError extends Error {
  abstract readonly retryable: boolean
  /** Why the call failed, when the adapter could tell (ProviderFailure); absent otherwise. */
  declare readonly failure?: ProviderFailure | undefined
}

export class RateLimitError extends AIError {
  override readonly name = 'RateLimitError'
  readonly retryable = true
  override readonly failure: ProviderFailure | undefined

  constructor(
    message: string,
    readonly provider?: string,
    readonly cause?: unknown,
    failure?: ProviderFailure,
  ) {
    super(message)
    this.failure = providerFailureOf(failure)
  }
}

export class TransientError extends AIError {
  override readonly name = 'TransientError'
  readonly retryable = true
  override readonly failure: ProviderFailure | undefined

  constructor(
    message: string,
    readonly provider?: string,
    readonly cause?: unknown,
    failure?: ProviderFailure,
  ) {
    super(message)
    this.failure = providerFailureOf(failure)
  }
}

export class QuotaExhaustedError extends AIError {
  override readonly name = 'QuotaExhaustedError'
  readonly retryable = true
  override readonly failure: ProviderFailure | undefined

  constructor(
    message: string,
    readonly provider?: string,
    readonly cause?: unknown,
    failure?: ProviderFailure,
  ) {
    super(message)
    this.failure = providerFailureOf(failure)
  }
}

export class AuthError extends AIError {
  override readonly name = 'AuthError'
  readonly retryable = false
  override readonly failure: ProviderFailure | undefined

  constructor(
    message: string,
    readonly provider?: string,
    readonly cause?: unknown,
    failure?: ProviderFailure,
  ) {
    super(message)
    this.failure = providerFailureOf(failure)
  }
}

export class FatalError extends AIError {
  override readonly name = 'FatalError'
  readonly retryable = false
  override readonly failure: ProviderFailure | undefined

  constructor(
    message: string,
    readonly provider?: string,
    readonly cause?: unknown,
    failure?: ProviderFailure,
  ) {
    super(message)
    this.failure = providerFailureOf(failure)
  }
}

export class GenerationControlError extends AIError {
  readonly retryable = false
  override readonly name = 'GenerationControlError'
  constructor(
    readonly code: 'unsupported_capability' | 'invalid_request' | 'canceled' | 'deadline_exceeded',
    readonly provider?: string,
  ) { super('Generation request control failed: ' + code) }
}

export function isGenerationControlError(value: unknown): value is GenerationControlError {
  if (!value || typeof value !== 'object') return false
  try {
    const error = value as Record<string, unknown>
    const code = error.code
    return error.name === 'GenerationControlError' && error.retryable === false &&
      typeof code === 'string' &&
      ['unsupported_capability', 'invalid_request', 'canceled', 'deadline_exceeded'].includes(code)
  } catch { return false }
}

/** Adapters must invoke admission before any client creation or provider I/O. */
export function assertGenerationCapabilities(
  adapter: Pick<AIAdapter, 'provider' | 'supportsCancellation' | 'supportsDeadline' | 'supportsJsonOutput' | 'callWithMetadata'>,
  req: AIRequest,
  options?: { requireMetadata?: boolean },
): void {
  if (req.responseFormat !== undefined && req.responseFormat !== 'json') {
    throw new GenerationControlError('invalid_request', adapter.provider)
  }
  if (req.responseFormat === 'json' && adapter.supportsJsonOutput !== true) {
    throw new GenerationControlError('unsupported_capability', adapter.provider)
  }
  if (options?.requireMetadata && typeof adapter.callWithMetadata !== 'function') {
    throw new GenerationControlError('unsupported_capability', adapter.provider)
  }
  if (req.signal !== undefined && (!(req.signal instanceof AbortSignal))) {
    throw new GenerationControlError('invalid_request', adapter.provider)
  }
  if (req.deadlineMs !== undefined && (!Number.isSafeInteger(req.deadlineMs) || req.deadlineMs < 0)) {
    throw new GenerationControlError('invalid_request', adapter.provider)
  }
  if ((req.signal !== undefined && adapter.supportsCancellation !== true) ||
      (req.deadlineMs !== undefined && adapter.supportsDeadline !== true)) {
    throw new GenerationControlError('unsupported_capability', adapter.provider)
  }
  if (req.signal?.aborted) throw new GenerationControlError('canceled', adapter.provider)
  if (req.deadlineMs !== undefined && req.deadlineMs <= Date.now()) {
    throw new GenerationControlError('deadline_exceeded', adapter.provider)
  }
}

export class GenerationResponseError extends AIError {
  readonly retryable = false
  override readonly name = 'GenerationResponseError'
  readonly code = 'invalid_response'
  /** Validation failed after a completed provider response, not a submission/cancellation proof. */
  readonly submissionStatus = 'response_received'
  /** Why the answer could not be used, when known: blocked, empty, truncated, invalid_json or invalid_response. */
  override readonly failure: ProviderFailure | undefined
  constructor(readonly provider?: string, failure?: ProviderFailure) {
    super('Invalid generation response')
    this.failure = providerFailureOf(failure)
  }
}

export function isGenerationResponseError(value: unknown): value is GenerationResponseError {
  if (!value || typeof value !== 'object') return false
  try {
    const error = value as Record<string, unknown>
    return error.name === 'GenerationResponseError' && error.retryable === false &&
      error.code === 'invalid_response' && error.submissionStatus === 'response_received'
  } catch { return false }
}

/**
 * A model list that is not complete: the provider still named a next page when the adapter's page cap was reached. Never a
 * partial list returned as success, so a host can't cache it as the whole catalog; keep the previous list and try later.
 */
export class ModelListTruncatedError extends AIError {
  readonly retryable = false
  override readonly name = 'ModelListTruncatedError'
  readonly code = 'model_list_truncated'
  constructor(
    /** Pages read before the cap stopped the listing. */
    readonly pagesRead: number,
    readonly provider?: string,
  ) { super('Model list truncated after ' + pagesRead + ' pages') }
}

export function isModelListTruncatedError(value: unknown): value is ModelListTruncatedError {
  if (!value || typeof value !== 'object') return false
  try {
    const error = value as Record<string, unknown>
    return error.name === 'ModelListTruncatedError' && error.retryable === false &&
      error.code === 'model_list_truncated' && typeof error.pagesRead === 'number'
  } catch { return false }
}

export class AllModelsFailedError extends FatalError {
  constructor(
    message: string,
    readonly lastError?: AIError,
  ) {
    super(message)
  }
}

export type FallbackChainEntry = {
  adapter: AIAdapter
  model?: string
}

export type ExecuteWithFallbackOpts = {
  timeoutMs?: number
  /**
   * When true, non-retryable AIErrors (AuthError, FatalError) from one provider
   * also fall through to the next provider in the chain instead of aborting.
   * Useful in multi-provider fallback scenarios where a misconfigured credential
   * for one provider should not block other healthy providers.
   * Default: false (non-retryable errors abort immediately — the safe default for single-provider use).
   */
  continueOnNonRetryable?: boolean
}

export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new TransientError(`Request timed out after ${ms}ms`, undefined, undefined, { reason: 'timeout' }))
    }, ms)
  })

  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timeoutId !== undefined) clearTimeout(timeoutId)
  })
}

function isRetryableError(err: unknown): err is AIError {
  return err instanceof AIError && err.retryable
}

const ALLOWED_USAGE_KEYS = new Set<string>(['promptTokens', 'completionTokens'])

/**
 * Runtime boundary guard — usage must carry token counts and NOTHING else.
 * Allowlist (not a denylist): the spec mandates `{ promptTokens, completionTokens }`
 * exactly, so any extra key — cost/price/credits, a novel currency name, or a nested
 * accounting object — is a host-domain leak and is rejected. Cost is host-domain.
 */
export function assertUsageBoundary(usage: AIUsage): void {
  const record = usage as AIUsage & Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!ALLOWED_USAGE_KEYS.has(key)) {
      throw new FatalError(
        `AIResponse.usage must carry only promptTokens/completionTokens — found host-domain field "${key}"`,
      )
    }
  }
  if (typeof usage.promptTokens !== 'number' || typeof usage.completionTokens !== 'number') {
    throw new FatalError('AIResponse.usage requires promptTokens and completionTokens')
  }
  if (
    !Number.isFinite(usage.promptTokens) ||
    usage.promptTokens < 0 ||
    !Number.isFinite(usage.completionTokens) ||
    usage.completionTokens < 0
  ) {
    throw new FatalError(
      'AIResponse.usage token counts must be finite non-negative numbers',
    )
  }
}

export { callWithRetry, failureReasonOf, isTransientFailure, parseRetryAfter, withRetry, type RetryPolicy } from './retry.js'

export async function executeWithFallback(
  req: AIRequest,
  chain: FallbackChainEntry[],
  opts?: ExecuteWithFallbackOpts,
): Promise<AIResponse> {
  if (chain.length === 0) {
    throw new AllModelsFailedError('All models failed')
  }

  const timeoutMs = opts?.timeoutMs ?? 30_000
  let lastError: AIError | undefined

  for (const entry of chain) {
    const callReq =
      entry.model !== undefined && entry.model !== req.model
        ? { ...req, model: entry.model }
        : req

    try {
      assertGenerationCapabilities(entry.adapter, callReq)
      const response = await withTimeout(entry.adapter.call(callReq), timeoutMs)
      assertUsageBoundary(response.usage)
      return response
    } catch (err) {
      if (isRetryableError(err) || (opts?.continueOnNonRetryable === true && err instanceof AIError)) {
        lastError = err
        continue
      }
      throw err
    }
  }

  throw new AllModelsFailedError(
    `All models failed${lastError ? `: ${lastError.message}` : ''}`,
    lastError,
  )
}
