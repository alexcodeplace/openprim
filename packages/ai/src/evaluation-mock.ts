import type { ModelOption } from './index.js'
import {
  EvaluationError, prepareEvaluationRequest, resolveEvaluationLimits, validateEvaluationAnswers,
  type AIEvaluationAdapter, type AIEvaluationRequest, type AIEvaluationResponse,
  type EvaluationLimits, type EvaluationQuestions, type PreparedEvaluation,
} from './evaluation.js'
import { encodeEvaluationJson } from './evaluation-json.js'
import { runEvaluationAttempt } from './evaluation-run.js'

export type MockEvaluationOptions = {
  models: readonly ModelOption[]
  limits?: EvaluationLimits
  /** Explicit fixture answers or faults. Untrusted input cannot select a mock directive. */
  respond: (input: PreparedEvaluation<EvaluationQuestions>['input']) => unknown | Promise<unknown>
}

/** Deterministic evaluation double using the same admission, validation and deadline contract. */
export function createMockEvaluation(options: MockEvaluationOptions): AIEvaluationAdapter {
  const invalid = () => new EvaluationError('invalid_request', { provider: 'mock' })
  if (!options || typeof options !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(options))) throw invalid()
  const fields = Object.getOwnPropertyDescriptors(options)
  if (!Object.hasOwn(fields, 'models') || !Object.hasOwn(fields, 'respond') || Reflect.ownKeys(options).some(key =>
    typeof key !== 'string' || !['models', 'limits', 'respond'].includes(key) || !fields[key]?.enumerable || !('value' in fields[key]!))) throw invalid()
  if (!Array.isArray(options.models) || !options.models.length || typeof options.respond !== 'function') throw invalid()
  const limits = resolveEvaluationLimits(Object.hasOwn(options, 'limits') ? options.limits : undefined)
  const copied = JSON.parse(encodeEvaluationJson(options.models, { ...limits, maxBytes: limits.maxRequestBytes })) as ModelOption[]
  if (copied.some(m => !m || typeof m.id !== 'string') || new Set(copied.map(m => m.id)).size !== copied.length) {
    throw new EvaluationError('invalid_request', { provider: 'mock' })
  }
  const models = new Map(copied.map(model => [model.id, model]))
  const respond = options.respond
  return {
    provider: 'mock',
    async evaluate<const Q extends EvaluationQuestions>(request: AIEvaluationRequest<Q>): Promise<AIEvaluationResponse<Q>> {
      if (!request || typeof request !== 'object') throw new EvaluationError('invalid_request', { provider: 'mock' })
      const descriptor = Object.getOwnPropertyDescriptor(request, 'model')
      if (!descriptor || !('value' in descriptor)) throw new EvaluationError('invalid_request', { provider: 'mock' })
      const model = models.get(descriptor.value as string)
      if (!model) throw new EvaluationError('unsupported_model', { provider: 'mock' })
      const prepared = prepareEvaluationRequest(request, model, limits)
      return runEvaluationAttempt(request, 'mock', async (_signal, attempt) => {
        attempt.submission = 'possibly_sent'
        // The fixture gets a separate copy; it cannot rewrite the validation rubric.
        const raw = await respond(JSON.parse(prepared.body) as PreparedEvaluation<EvaluationQuestions>['input'])
        attempt.submission = 'responded'
        return {
          model: prepared.input.model, provider: 'mock',
          answers: validateEvaluationAnswers(prepared.input.questions, raw, limits),
          usage: null, providerRequestId: null,
        }
      })
    },
  }
}
