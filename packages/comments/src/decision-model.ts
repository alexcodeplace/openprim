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
  evaluate(request: {
    readonly model: string
    readonly state: { readonly body: string }
    readonly questions: { readonly spam: SpamQuestion }
    readonly timeoutMs: number
    readonly signal: AbortSignal
  }): Promise<{ model: string; answers: { readonly spam: { type: 'boolean'; probability: number } } }>
}

/** A loop in the data would never end. */
const MAX_DEPTH = 32

/** Runs no getter and no `toJSON`, and refuses what JSON doesn't have. */
function copyPlain(value: unknown, depth = 0): DecisionJson {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value !== 'object' || depth > MAX_DEPTH) throw new TypeError('must be plain data')
  const isList = Array.isArray(value), prototype: unknown = Object.getPrototypeOf(value)
  const keys = Reflect.ownKeys(value).filter((key) => !(isList && key === 'length'))
  if (isList ? prototype !== Array.prototype || keys.length !== value.length || keys.some((key, index) => key !== String(index))
    : prototype !== null && prototype !== Object.prototype) throw new TypeError('must be plain data')
  const entries = keys.map((key): [string, DecisionJson] => {
    const property = Object.getOwnPropertyDescriptor(value, key)!
    if (typeof key !== 'string' || !('value' in property) || !property.enumerable) throw new TypeError('must be plain data')
    return [key, copyPlain(property.value, depth + 1)]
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
  const answers = own(response, 'answers'), answer = own(answers, 'spam'), probability = own(answer, 'probability')
  if (own(response, 'model') !== model || own(answer, 'type') !== 'boolean' || Reflect.ownKeys(answers as object).length !== 1) return null
  return typeof probability === 'number' && probability >= 0 && probability <= 1 ? probability : null
}

const ERROR_CODES = ['invalid_request', 'unsupported_model', 'unsupported_capability', 'invalid_response', 'model_mismatch', 'fallback_forbidden',
  'auth', 'quota', 'rate_limit', 'http', 'transient', 'network', 'timeout', 'aborted'] as const
export type DecisionErrorCode = typeof ERROR_CODES[number]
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
    && typeof provider === 'string' && ['not_sent', 'possibly_sent', 'responded'].includes(submission as string)
    && (httpStatus === undefined || (Number.isInteger(httpStatus) && (httpStatus as number) >= 100 && (httpStatus as number) <= 599))
    && (retryAfterMs === undefined || (typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs >= 0))
}
