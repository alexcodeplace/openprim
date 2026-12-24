import type { AIUsage, ModelOption } from './index.js'
import {
  EvaluationError, prepareEvaluationRequest, resolveEvaluationLimits, validateEvaluationAnswers,
  type AIEvaluationAdapter, type AIEvaluationRequest, type AIEvaluationResponse,
  type EvaluationLimits, type EvaluationQuestions,
} from './evaluation.js'
import { encodeEvaluationJson } from './evaluation-json.js'
import { evaluationRetryAfter, readEvaluationResponse } from './evaluation-http.js'
import { runEvaluationAttempt } from './evaluation-run.js'

export type VercelEvaluationOptions = {
  apiKey: string
  /** Projection of the host's already-authorized model catalog, not a new registry. */
  models: readonly ModelOption[]
  limits?: EvaluationLimits
  gateway?: { only?: readonly string[]; zeroDataRetention?: boolean }
}
const provider = 'vercel'
const endpoint = 'https://ai-gateway.vercel.sh/v1/evaluate'

function record(value: unknown, code: 'invalid_request' | 'invalid_response' = 'invalid_response'): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new EvaluationError(code, { provider })
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== null && prototype !== Object.prototype) throw new EvaluationError(code, { provider })
  return value as Record<string, unknown>
}
function optionalRecord(value: unknown): Record<string, unknown> | null {
  return value === undefined ? null : record(value)
}

function configuration(value: unknown): VercelEvaluationOptions {
  const raw = record(value, 'invalid_request')
  const descriptors = Object.getOwnPropertyDescriptors(raw)
  if (Reflect.ownKeys(raw).some(key => typeof key !== 'string' || !['apiKey', 'models', 'limits', 'gateway'].includes(key))
    || Object.values(descriptors).some(d => !('value' in d) || !d.enumerable)) throw new EvaluationError('invalid_request', { provider })
  const serializable = Object.fromEntries(Object.entries(descriptors).filter(([, d]) => d.value !== undefined).map(([key, d]) => [key, d.value]))
  const limits = resolveEvaluationLimits()
  const config = record(JSON.parse(encodeEvaluationJson(serializable, { ...limits, maxBytes: limits.maxRequestBytes })), 'invalid_request')
  if (typeof config.apiKey !== 'string' || !/^[!-~]{1,8192}$/.test(config.apiKey) || !Array.isArray(config.models) || !config.models.length) {
    throw new EvaluationError('invalid_request', { provider })
  }
  const seen = new Set<string>()
  for (const value of config.models) {
    const model = record(value, 'invalid_request')
    if (typeof model.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9/._:-]{0,255}$/.test(model.id) || seen.has(model.id)
      || typeof model.label !== 'string' || !model.label.length) throw new EvaluationError('invalid_request', { provider })
    seen.add(model.id)
    const caps = record(record(model.capabilities, 'invalid_request').evaluate, 'invalid_request')
    if (caps.protocol !== 'vercel-evaluation') throw new EvaluationError('unsupported_capability', { provider })
  }
  if (config.gateway !== undefined) {
    const gateway = record(config.gateway, 'invalid_request')
    if (Object.keys(gateway).some(k => !['only', 'zeroDataRetention'].includes(k))
      || (gateway.zeroDataRetention !== undefined && typeof gateway.zeroDataRetention !== 'boolean')
      || (gateway.only !== undefined && (!Array.isArray(gateway.only) || !gateway.only.length || gateway.only.length > 64
        || gateway.only.some(v => typeof v !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,79}$/.test(v))))) {
      throw new EvaluationError('invalid_request', { provider })
    }
  }
  resolveEvaluationLimits(config.limits as EvaluationLimits | undefined)
  return config as unknown as VercelEvaluationOptions
}


function routing(raw: Record<string, unknown>, requestedModel: string): string | null {
  if (raw.model !== requestedModel) throw new EvaluationError('model_mismatch')
  const metadata = optionalRecord(raw.providerMetadata)
  const gateway = optionalRecord(metadata?.gateway)
  const route = optionalRecord(gateway?.routing)
  if (route) {
    for (const key of ['originalModelId', 'canonicalSlug']) {
      if (route[key] !== undefined && route[key] !== requestedModel) throw new EvaluationError('model_mismatch')
    }
    if (route.modelAttempts !== undefined) {
      if (!Array.isArray(route.modelAttempts)) throw new EvaluationError('invalid_response')
      if (route.modelAttempts.length > 1) throw new EvaluationError('fallback_forbidden')
      for (const value of route.modelAttempts) {
        const attempt = record(value)
        if (attempt.canonicalSlug !== requestedModel) throw new EvaluationError('model_mismatch')
        if (attempt.triggeredBy !== undefined) {
          if (!Array.isArray(attempt.triggeredBy)) throw new EvaluationError('invalid_response')
          if (attempt.triggeredBy.length) throw new EvaluationError('fallback_forbidden')
        }
      }
    }
  }
  const id = gateway?.generationId
  return typeof id === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(id) ? id : null
}

function usage(raw: unknown): AIUsage | null {
  if (raw === undefined || raw === null) return null
  const value = record(raw)
  for (const key of ['inputTokens', 'outputTokens']) {
    if (value[key] !== undefined && (typeof value[key] !== 'number' || !Number.isSafeInteger(value[key]) || (value[key] as number) < 0)) {
      throw new EvaluationError('invalid_response')
    }
  }
  if (value.inputTokens === undefined || value.outputTokens === undefined) return null
  return { promptTokens: value.inputTokens as number, completionTokens: value.outputTokens as number }
}

/** Model-independent Vercel evaluation protocol. Credentials are supplied by the host. */
export function vercelEvaluation(options: unknown, fetchImpl: typeof fetch = fetch): AIEvaluationAdapter {
  const config = configuration(options)
  if (typeof fetchImpl !== 'function') throw new EvaluationError('invalid_request', { provider })
  const models = new Map(config.models.map(model => [model.id, model]))
  return {
    provider,
    async evaluate<const Q extends EvaluationQuestions>(request: AIEvaluationRequest<Q>): Promise<AIEvaluationResponse<Q>> {
      if (typeof request !== 'object' || request === null) throw new EvaluationError('invalid_request', { provider })
      const descriptor = Object.getOwnPropertyDescriptor(request, 'model')
      if (!descriptor || !('value' in descriptor)) throw new EvaluationError('invalid_request', { provider })
      const model = models.get(descriptor.value as string)
      if (!model) throw new EvaluationError('unsupported_model', { provider })
      const prepared = prepareEvaluationRequest(request, model, config.limits)
      const body = config.gateway ? encodeEvaluationJson({ ...prepared.input, providerOptions: { gateway: config.gateway } }, {
        ...prepared.limits, maxBytes: prepared.limits.maxRequestBytes,
      }) : prepared.body
      return runEvaluationAttempt(request, provider, async (signal, attempt) => {
        attempt.submission = 'possibly_sent'
        const response = await fetchImpl(endpoint, {
          method: 'POST', redirect: 'manual',
          headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
          body, signal,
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
        for (const [name, value] of response.headers) {
          if (name.startsWith('x-ai-gateway-evaluation-fallback-') && value && !(name.endsWith('-triggered') && value === 'false')) {
            void response.body?.cancel().catch(() => undefined)
            throw new EvaluationError('fallback_forbidden')
          }
        }
        const raw = record(await readEvaluationResponse(response, prepared.limits, signal))
        const providerRequestId = routing(raw, prepared.input.model)
        return {
          model: prepared.input.model, provider,
          answers: validateEvaluationAnswers(prepared.input.questions, raw.answers, prepared.limits),
          usage: usage(raw.usage), providerRequestId,
        }
      })
    },
  }
}
