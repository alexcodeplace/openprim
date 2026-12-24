import {
  isEvaluationError, prepareEvaluationQuestions, validateEvaluationAnswers,
  type AIEvaluationAdapter, type EvaluationQuestion,
} from '@openprim/ai/evaluation'
import { CommentModerationError } from './errors.js'
import { MAX_BODY_LEN, normalizeCommentInput } from './model.js'
import { runModeration } from './moderation-control.js'
import type { CommentModerator } from './moderation.js'

export type CommentDecisionModeratorOptions = {
  model: string
  question: Extract<EvaluationQuestion, { type: 'boolean' }>
  threshold?: number
  timeoutMs: number
  /** Required trusted host anonymization. The bridge never falls back to the raw body. */
  redactBody: (body: string) => string
}

function invalid(detail: string): never { throw new CommentModerationError(detail) }

/** Bind explicit spam policy to shared evaluation, without forwarding private comment metadata. */
export function decisionModerator(adapter: AIEvaluationAdapter, options: CommentDecisionModeratorOptions): CommentModerator {
  if (!options || typeof options !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(options))) {
    invalid('invalid decision configuration')
  }
  const descriptors = Object.getOwnPropertyDescriptors(options)
  const fields = ['model', 'question', 'threshold', 'timeoutMs', 'redactBody']
  if (!['model', 'question', 'timeoutMs', 'redactBody'].every(key => Object.hasOwn(descriptors, key))
    || Reflect.ownKeys(options).some(key => typeof key !== 'string' || !fields.includes(key))
    || Object.values(descriptors).some(descriptor => !('value' in descriptor) || !descriptor.enumerable)) {
    invalid('invalid decision configuration')
  }
  const { model, timeoutMs, redactBody } = options
  const threshold = options.threshold === undefined ? 0.5 : options.threshold
  if (typeof model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9/._:-]{0,255}$/.test(model)
    || typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0 || threshold > 1
    || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647
    || typeof redactBody !== 'function' || typeof adapter?.evaluate !== 'function') {
    invalid('invalid decision configuration')
  }
  const policy = (() => {
    try {
      const questions = prepareEvaluationQuestions({ spam: options.question })
      if (questions.spam.type !== 'boolean') invalid('decision policy must ask whether the body is spam')
      return questions
    } catch { return invalid('invalid decision policy') }
  })()
  const evaluate = adapter.evaluate.bind(adapter)
  return {
    async classify(input, outerControl) {
      try {
        const normalized = normalizeCommentInput(input)
        const deadline = outerControl === undefined ? timeoutMs : Math.min(timeoutMs, outerControl.timeoutMs)
        return await runModeration(deadline, outerControl?.signal, async control => {
          const started = performance.now()
          const body = redactBody(normalized.body)
          if (typeof body !== 'string' || !body.trim() || body.length > MAX_BODY_LEN) invalid('invalid redacted comment')
          const privateValues = normalized.author.kind === 'user'
            ? [normalized.author.userId, normalized.target.id]
            : [normalized.author.name, normalized.author.email, normalized.author.url, normalized.target.id]
          const comparable = body.toLowerCase()
          if (privateValues.some(value => typeof value === 'string' && value.length > 0 && comparable.includes(value.toLowerCase()))) {
            invalid('comment redaction left known private data')
          }
          // Do not expose the validation rubric's private snapshot to a custom adapter.
          const questions = prepareEvaluationQuestions(policy)
          const remaining = Math.ceil(control.timeoutMs - (performance.now() - started))
          if (remaining <= 0 || control.signal.aborted) invalid('classification deadline expired')
          const response: unknown = await evaluate({ model, state: { body }, questions, timeoutMs: remaining, signal: control.signal })
          try {
            if (typeof response !== 'object' || response === null) invalid('invalid decision verdict')
            const modelField = Object.getOwnPropertyDescriptor(response, 'model')
            const answersField = Object.getOwnPropertyDescriptor(response, 'answers')
            if (!modelField || !('value' in modelField) || modelField.value !== model
              || !answersField || !('value' in answersField)) invalid('invalid decision verdict')
            const answers = validateEvaluationAnswers(policy, answersField.value)
            return { status: answers.spam.probability >= threshold ? 'spam' as const : 'published' as const }
          } catch { return invalid('invalid decision verdict') }
        })
      } catch (error) {
        if (isEvaluationError(error)) throw error
        return invalid('decision moderation failed')
      }
    },
  }
}
