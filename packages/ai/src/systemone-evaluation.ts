import type { AIUsage, ModelOption } from './index.js'
import { EvaluationError, prepareEvaluationRequest, resolveEvaluationLimits, validateEvaluationAnswers,
  type AIEvaluationAdapter, type AIEvaluationRequest, type AIEvaluationResponse, type EvaluationLimits,
  type EvaluationQuestions, type ResolvedEvaluationLimits } from './evaluation.js'
import { encodeEvaluationJson } from './evaluation-json.js'
import { readEvaluationResponse, evaluationRetryAfter } from './evaluation-http.js'
import { runEvaluationAttempt } from './evaluation-run.js'

export type SystemOneEvaluationOptions = {
  /** Trusted host identity and endpoint, never a URL from an evaluation request. */
  provider: string
  endpoint: string
  apiKey: string
  models: readonly ModelOption[]
  limits?: EvaluationLimits
  userAgent?: string
  /** Explicit response-envelope and endpoint contract; never inferred from provider output. */
  transport?: 'native' | 'cloudflare-rest'
}

const REST_QUESTION_ID = /^[A-Za-z0-9_.-]{1,100}$/

function record(value: unknown, code: 'invalid_request' | 'invalid_response' = 'invalid_response'): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new EvaluationError(code)
  return value as Record<string, unknown>
}

function configuration(value: unknown): SystemOneEvaluationOptions {
  const raw = record(value, 'invalid_request')
  const fields = ['provider', 'endpoint', 'apiKey', 'models', 'limits', 'userAgent', 'transport']
  const descriptors = Object.getOwnPropertyDescriptors(raw)
  if (Reflect.ownKeys(raw).some(key => typeof key !== 'string' || !fields.includes(key))
    || Object.values(descriptors).some(descriptor => !('value' in descriptor) || !descriptor.enumerable)) throw new EvaluationError('invalid_request')
  const limits = resolveEvaluationLimits()
  const data = Object.fromEntries(Object.entries(descriptors).filter(([, descriptor]) => descriptor.value !== undefined).map(([key, descriptor]) => [key, descriptor.value]))
  const config = record(JSON.parse(encodeEvaluationJson(data, { ...limits, maxBytes: limits.maxRequestBytes })), 'invalid_request')
  if (typeof config.provider !== 'string' || !/^[a-z][a-z0-9-]{0,79}$/.test(config.provider)
    || typeof config.apiKey !== 'string' || !/^[!-~]{1,8192}$/.test(config.apiKey)
    || typeof config.endpoint !== 'string' || config.endpoint.length > 2048
    || (config.transport !== undefined && config.transport !== 'native' && config.transport !== 'cloudflare-rest')
    || (config.userAgent !== undefined && (typeof config.userAgent !== 'string' || !/^[\x20-\x7e]{1,200}$/.test(config.userAgent)))) throw new EvaluationError('invalid_request')
  let endpoint: URL
  try { endpoint = new URL(config.endpoint) } catch { throw new EvaluationError('invalid_request') }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
    || endpoint.href !== config.endpoint || endpoint.pathname.includes('%')
    || endpoint.pathname.includes('//')) throw new EvaluationError('invalid_request')
  const restPath = /^\/client\/v4\/accounts\/[A-Fa-f0-9]{32}\/ai\/run\/((?:[A-Za-z0-9@_.-]+\/)+[A-Za-z0-9@_.-]+)$/.exec(endpoint.pathname)
  if (config.transport === 'cloudflare-rest' ? !restPath : !endpoint.pathname.endsWith('/v1/systemone')) {
    throw new EvaluationError('invalid_request')
  }
  if (!Array.isArray(config.models) || !config.models.length) throw new EvaluationError('invalid_request')
  const seen = new Set<string>()
  for (const value of config.models) {
    const model = record(value, 'invalid_request')
    if (typeof model.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9/._:-]{0,255}$/.test(model.id)
      || seen.has(model.id) || typeof model.label !== 'string' || !model.label.length) throw new EvaluationError('invalid_request')
    seen.add(model.id)
    const caps = record(record(model.capabilities, 'invalid_request').evaluate, 'invalid_request')
    if (caps.protocol !== 'systemone-evaluation') throw new EvaluationError('unsupported_capability')
  }
  if (config.transport === 'cloudflare-rest' && (config.models.length !== 1
    || record(config.models[0], 'invalid_request').id !== restPath![1]!.split('/').at(-1))) {
    throw new EvaluationError('invalid_request')
  }
  resolveEvaluationLimits(config.limits as EvaluationLimits | undefined)
  return config as unknown as SystemOneEvaluationOptions
}

function normalizeAnswers(questions: EvaluationQuestions, value: unknown, limits: ResolvedEvaluationLimits): Record<string, unknown> {
  const answers = record(value)
  if (Object.keys(answers).length !== Object.keys(questions).length
    || Object.keys(questions).some(key => !Object.hasOwn(answers, key))) throw new EvaluationError('invalid_response')
  return Object.fromEntries(Object.entries(questions).map(([key, question]) => {
    const answer = record(answers[key])
    if (question.type === 'boolean') {
      if (answer.type !== 'noul') throw new EvaluationError('invalid_response')
      return [key, { type: 'boolean', probability: answer.noul }]
    }
    if (question.type === 'score' && answer.legend !== undefined) {
      const legend = record(answer.legend)
      const expected = question.criteria.map((_, index) => String(index))
      if (Object.keys(legend).length !== expected.length || expected.some(key => !Object.hasOwn(legend, key))) throw new EvaluationError('invalid_response')
      const bounds = { ...limits, maxBytes: limits.maxResponseBytes }
      if (expected.some((key, index) => encodeEvaluationJson(legend[key], bounds, 'invalid_response') !== encodeEvaluationJson(question.criteria[index], { ...limits, maxBytes: limits.maxRequestBytes }))) throw new EvaluationError('invalid_response')
    }
    return [key, answer]
  }))
}

function usage(value: unknown): AIUsage | null {
  if (value === undefined || value === null) return null
  const raw = record(value)
  for (const key of ['input_tokens', 'output_tokens']) {
    if (raw[key] !== undefined && (typeof raw[key] !== 'number' || !Number.isSafeInteger(raw[key]) || (raw[key] as number) < 0)) throw new EvaluationError('invalid_response')
  }
  if (raw.input_tokens === undefined || raw.output_tokens === undefined) return null
  return { promptTokens: raw.input_tokens as number, completionTokens: raw.output_tokens as number }
}

/** Native System One protocol only. The host owns models, credentials, funding and retry scheduling. */
export function systemOneEvaluation(options: unknown, fetchImpl: typeof fetch = fetch): AIEvaluationAdapter {
  const config = configuration(options)
  if (typeof fetchImpl !== 'function') throw new EvaluationError('invalid_request')
  const models = new Map(config.models.map(model => [model.id, model]))
  return {
    provider: config.provider,
    async evaluate<const Q extends EvaluationQuestions>(request: AIEvaluationRequest<Q>): Promise<AIEvaluationResponse<Q>> {
      if (typeof request !== 'object' || request === null) throw new EvaluationError('invalid_request')
      const descriptor = Object.getOwnPropertyDescriptor(request, 'model')
      if (!descriptor || !('value' in descriptor)) throw new EvaluationError('invalid_request')
      const model = models.get(descriptor.value as string)
      if (!model) throw new EvaluationError('unsupported_model')
      const prepared = prepareEvaluationRequest(request, model, config.limits)
      if (config.transport === 'cloudflare-rest' && (Object.keys(prepared.input.questions).length > 64
        || Object.keys(prepared.input.questions).some(key => !REST_QUESTION_ID.test(key)))) {
        throw new EvaluationError('invalid_request')
      }
      const questions = Object.fromEntries(Object.entries(prepared.input.questions).map(([key, question]) => [key,
        question.type === 'boolean' ? { ...question, type: 'noul' } : question]))
      const body = encodeEvaluationJson({ ...prepared.input, questions }, { ...prepared.limits, maxBytes: prepared.limits.maxRequestBytes })
      return runEvaluationAttempt(request, config.provider, async (signal, attempt) => {
        attempt.submission = 'possibly_sent'
        const response = await fetchImpl(config.endpoint, {
          method: 'POST', redirect: 'manual', body, signal,
          headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json',
            ...(config.userAgent ? { 'User-Agent': config.userAgent } : {}) },
        })
        attempt.submission = 'responded'
        attempt.httpStatus = response.status
        if (signal.aborted) {
          void response.body?.cancel().catch(() => undefined)
          signal.throwIfAborted()
        }
        if (!response.ok) {
          void response.body?.cancel().catch(() => undefined)
          const code = response.status === 401 || response.status === 403 ? 'auth'
            : response.status === 402 ? 'quota' : response.status === 429 ? 'rate_limit'
              : response.status >= 500 || response.status === 408 || response.status === 425 ? 'transient' : 'http'
          throw new EvaluationError(code, { httpStatus: response.status, retryAfterMs: evaluationRetryAfter(response) })
        }
        const payload = record(await readEvaluationResponse(response, prepared.limits, signal))
        let raw = payload
        if (config.transport === 'cloudflare-rest') {
          if (payload.success === false) throw new EvaluationError('http', { httpStatus: response.status })
          if (payload.success !== true || !Array.isArray(payload.errors) || payload.errors.length !== 0) {
            throw new EvaluationError('invalid_response')
          }
          raw = record(payload.result)
        }
        if (raw.model !== prepared.input.model) throw new EvaluationError('model_mismatch')
        return {
          model: prepared.input.model, provider: config.provider,
          answers: validateEvaluationAnswers(prepared.input.questions, normalizeAnswers(prepared.input.questions, raw.answers, prepared.limits), prepared.limits),
          usage: usage(raw.usage),
          providerRequestId: typeof raw.id === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(raw.id) ? raw.id : null,
        }
      })
    },
  }
}
