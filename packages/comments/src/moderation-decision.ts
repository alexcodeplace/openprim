import { copySpamQuestion, isDecisionError, readSpamProbability, type CommentDecisionAdapter, type SpamQuestion } from './decision-model.js'
import { CommentModerationError } from './errors.js'
import { MAX_BODY_LEN, normalizeComment } from './model.js'
import { runModeration } from './moderation-control.js'
import type { CommentModerator } from './moderation.js'

export type { CommentDecisionAdapter, DecisionJson, DecisionText, SpamQuestion } from './decision-model.js'

export type CommentDecisionModeratorOptions = {
  model: string
  question: SpamQuestion
  threshold?: number
  timeoutMs: number
  /** Required trusted host anonymization. The bridge never falls back to the raw body. */
  redactBody: (body: string) => string
}

function invalid(detail: string): never { throw new CommentModerationError(detail) }

/** Asks a decision model whether a comment is spam, without telling it who wrote it or where. */
export function decisionModerator(adapter: CommentDecisionAdapter, options: CommentDecisionModeratorOptions): CommentModerator {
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
  const question = (() => {
    try { return copySpamQuestion(options.question) } catch { return invalid('invalid decision policy') }
  })()
  const evaluate = adapter.evaluate.bind(adapter)
  return {
    async classify(input, outerControl) {
      try {
        const normalized = normalizeComment(input)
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
          const remaining = Math.ceil(control.timeoutMs - (performance.now() - started))
          if (remaining <= 0 || control.signal.aborted) invalid('classification deadline expired')
          // An adapter gets a copy of its own, so that it can't change the question for the next comment.
          const questions = { spam: copySpamQuestion(question) }
          const response: unknown = await evaluate({ model, state: { body }, questions, timeoutMs: remaining, signal: control.signal })
          const probability = readSpamProbability(response, model)
          if (probability === null) return invalid('invalid decision verdict')
          return { status: probability >= threshold ? 'spam' as const : 'published' as const }
        })
      } catch (error) {
        if (isDecisionError(error)) throw error
        return invalid('decision moderation failed')
      }
    },
  }
}
