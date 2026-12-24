/** Plain data, as in JSON. */
export type DecisionJson = null | boolean | number | string | readonly DecisionJson[] | { readonly [key: string]: DecisionJson }
export type DecisionText = string | readonly DecisionJson[] | { readonly [key: string]: DecisionJson }

export type SpamQuestion = {
  readonly type: 'boolean'
  readonly instructions: DecisionText
  /** What counts as spam, and what doesn't. */
  readonly criteria?: { readonly true: DecisionText; readonly false: DecisionText }
}

/** What `decisionModerator` asks, and what it needs back. The evaluation adapters of `@openprim/ai` fit, and so does an object of your own. */
export type CommentDecisionAdapter = {
  // Not a method: TypeScript would let an adapter through that needs more than it gets.
  evaluate: (request: {
    readonly model: string
    readonly state: { readonly body: string }
    readonly questions: { readonly spam: SpamQuestion }
    readonly timeoutMs: number
    readonly signal: AbortSignal
  }) => Promise<{ model: string; answers: { readonly spam: { type: 'boolean'; probability: number } } }>
}

/** The limits of `@openprim/ai`. A loop in the data would never end, and a part that is in there often is copied each time. */
const MAX_DEPTH = 32, MAX_PARTS = 20_000, MAX_TEXT_BYTES = 1_048_576
const encoder = new TextEncoder()

/** Runs no getter and no `toJSON`, and refuses what JSON doesn't have. */
function copyPlain(value: unknown, depth = 0, used = { parts: 0, bytes: 0 }): DecisionJson {
  const count = (text: string) => {
    if (text.length > MAX_TEXT_BYTES || (used.bytes += encoder.encode(text).byteLength) > MAX_TEXT_BYTES) throw new TypeError('is too long')
  }
  if (++used.parts > MAX_PARTS || depth > MAX_DEPTH) throw new TypeError('has too many parts')
  if (typeof value === 'string') count(value)
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value !== 'object') throw new TypeError('must be plain data')
  const isList = Array.isArray(value), prototype: unknown = Object.getPrototypeOf(value)
  const keys = Reflect.ownKeys(value).filter((key) => !(isList && key === 'length'))
  if (isList ? prototype !== Array.prototype || keys.length !== value.length || keys.some((key, index) => key !== String(index))
    : prototype !== null && prototype !== Object.prototype) throw new TypeError('must be plain data')
  const entries = keys.map((key): [string, DecisionJson] => {
    const property = Object.getOwnPropertyDescriptor(value, key)!
    if (typeof key !== 'string' || !('value' in property) || !property.enumerable) throw new TypeError('must be plain data')
    if (!isList) count(key)
    return [key, copyPlain(property.value, depth + 1, used)]
  })
  return isList ? entries.map(([, item]) => item) : Object.fromEntries(entries)
}

const isRecord = (value: DecisionJson | undefined): value is { readonly [key: string]: DecisionJson } =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const saysSomething = (value: DecisionJson | undefined): boolean =>
  typeof value === 'string' ? value.trim() !== '' : typeof value === 'object' && value !== null && Object.keys(value).length > 0

/** A checked copy, so that nobody changes the question afterwards. */
export function copySpamQuestion(value: unknown): SpamQuestion {
  const question = copyPlain(value)
  if (!isRecord(question) || question.type !== 'boolean' || !saysSomething(question.instructions)
    || Object.keys(question).some((key) => !['type', 'instructions', 'criteria'].includes(key))) throw new TypeError('must be a question for yes or no')
  const { criteria } = question
  if (criteria !== undefined && !(isRecord(criteria) && Object.keys(criteria).length === 2 && saysSomething(criteria.true) && saysSomething(criteria.false))) {
    throw new TypeError('criteria must say what true and false mean')
  }
  return question as SpamQuestion
}

function own(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null) return undefined
  const property = Object.getOwnPropertyDescriptor(value, key)
  return property && 'value' in property ? property.value : undefined
}

/** How sure this model is that the text is spam. `null` when the answer is anything else than an answer to that question. */
export function readSpamProbability(response: unknown, model: string): number | null {
  if (own(response, 'model') !== model) return null
  let answers: DecisionJson
  try { answers = copyPlain(own(response, 'answers')) } catch { return null }
  if (!isRecord(answers) || Object.keys(answers).length !== 1) return null
  const { spam } = answers
  if (!isRecord(spam) || spam.type !== 'boolean') return null
  const { probability } = spam
  return typeof probability === 'number' && probability >= 0 && probability <= 1 ? probability : null
}

export const ERROR_CODES = ['invalid_request', 'unsupported_model', 'unsupported_capability', 'invalid_response', 'model_mismatch', 'fallback_forbidden',
  'auth', 'quota', 'rate_limit', 'http', 'transient', 'network', 'timeout', 'aborted'] as const
export type DecisionErrorCode = typeof ERROR_CODES[number]
export const SUBMISSIONS = ['not_sent', 'possibly_sent', 'responded'] as const
const RETRYABLE: readonly string[] = ['rate_limit', 'transient', 'network', 'timeout'] satisfies DecisionErrorCode[]

/**
 * An `EvaluationError` of `@openprim/ai` says why a call failed and holds nothing private, so it goes on as it is. Every other error could
 * quote the comment. It is known by its content, so it doesn't matter which copy of the package made it.
 */
export function isDecisionError(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const { name, code, retryable, provider, submission, httpStatus, retryAfterMs } = value as Record<string, unknown>
  return name === 'EvaluationError'
    && (ERROR_CODES as readonly unknown[]).includes(code) && retryable === RETRYABLE.includes(code as string)
    && typeof provider === 'string' && (SUBMISSIONS as readonly unknown[]).includes(submission)
    && (httpStatus === undefined || (Number.isInteger(httpStatus) && (httpStatus as number) >= 100 && (httpStatus as number) <= 599))
    && (retryAfterMs === undefined || (typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs >= 0))
}
