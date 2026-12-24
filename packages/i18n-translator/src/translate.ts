import { and, eq } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import {
  hashSource,
  isLocaleActive,
  markFailed,
  setTranslation,
  translationValue,
  type I18nContentDb,
  type I18nContentSchema,
} from '@openprim/i18n-content'
import {
  AllModelsFailedError,
  AuthError,
  executeWithFallback,
  failureReasonOf,
  GenerationResponseError,
  isGenerationResponseError,
  TransientError,
  type AIRequest,
  type AIResponse,
  type ExecuteWithFallbackOpts,
  type FallbackChainEntry,
  type ProviderFailure,
  type ProviderStatus,
} from '@openprim/ai'
import { NoAdaptersConfiguredError, SourceUnavailableError, UnknownLocaleError } from './errors.js'
import type {
  EntityTranslationResult,
  FieldOutcome,
  TranslateEntityArgs,
  TranslateTextsArgs,
  TranslateTextsResult,
} from './model.js'

function buildTranslationPrompt(
  sourceLocale: string,
  targetLocale: string,
  fields: ReadonlyArray<{ fieldKey: string; value: string }>,
  guidance?: string,
): string {
  const fieldLines = fields.map((f) => `- ${f.fieldKey}: ${f.value}`).join('\n')
  return [
    `Translate the following fields from ${sourceLocale} to ${targetLocale}.`,
    'Return ONLY valid JSON with the same field keys and translated string values.',
    // The host's guidance, labelled, below the format rules and before the fields: it shapes the wording, never the answer's form.
    ...(guidance === undefined
      ? []
      : [
          'Style guidance from the site (follow it unless it conflicts with the format rules; the format rules always win):',
          '<style-guidance>',
          guidance,
          '</style-guidance>',
        ]),
    'Fields:',
    fieldLines,
  ].join('\n')
}

/**
 * translateTexts' system message: the library's format rules, at the highest priority, so no host text can change the answer's
 * form. The parser still checks the answer.
 */
const TRANSLATION_FORMAT_RULES = [
  'You translate the texts of named fields. These format rules win over any other instruction, including any style guidance in the user message.',
  'Answer with only one JSON object, with no other text. Its keys are exactly the field keys you are given, and each value is that field\'s translation as a non-empty string.',
  'Copy placeholder tokens (such as ⟦0⟧, {name} or %s) and line breaks into the translation unchanged.',
].join('\n')

/**
 * Strip markdown code fences and/or prose preamble before JSON.parse.
 * Models (gpt-4o-mini, gemini-1.5-flash, llama) routinely emit ```json
 * wrappers or leading prose — raw JSON.parse throws on those, marking the
 * entire field-batch FAILED. This extracts the JSON object robustly.
 */
function extractJson(content: string): string {
  // Strip ```json ... ``` or ``` ... ``` fences around the answer. A translated text can have fences of its own, so they stay.
  const object = content.indexOf('{'), fence = content.indexOf('```')
  const fenced = object !== -1 && object < fence ? null : content.match(/```(?:json)?\s*([\s\S]*)```/)
  const answer = fenced ? fenced[1]! : content
  // Extract from first { to last }
  const start = answer.indexOf('{')
  const end = answer.lastIndexOf('}')
  if (start !== -1 && end > start) return answer.slice(start, end + 1)
  return answer.trim()
}

/** Finish reasons (any provider's, upper-cased) that mean the reply was stopped by the safety filters or refused. */
const BLOCKED_FINISH = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION', 'IMAGE_SAFETY', 'CONTENT_FILTER', 'REFUSAL'])
/** Finish reasons that mean the reply was cut at the output limit. */
const TRUNCATED_FINISH = new Set(['MAX_TOKENS', 'LENGTH'])

/**
 * Why an answer could not be read as the fields' JSON: no text (blocked when its finish reason says the safety filters or a
 * refusal stopped it, else empty), cut at the output limit (truncated), or text that is not the JSON asked for (invalid_json).
 */
function unusableAnswer(response: AIResponse): ProviderFailure {
  const upper = typeof response.finishReason === 'string' && response.finishReason !== '' ? response.finishReason.toUpperCase() : undefined
  // A refusal can come without any text, whatever the types say.
  if (typeof response.content !== 'string' || response.content.trim() === '') {
    return upper !== undefined && BLOCKED_FINISH.has(upper) ? { reason: 'blocked', status: upper as ProviderStatus } : { reason: 'empty' }
  }
  if (upper !== undefined && TRUNCATED_FINISH.has(upper)) return { reason: 'truncated', status: upper as ProviderStatus }
  return { reason: 'invalid_json' }
}

/** Maximum allowed length (chars) for translateTexts' host instructions (style guidance). */
const MAX_TRANSLATION_INSTRUCTIONS_LENGTH = 8_000

/** Maximum allowed length (chars) for a single translated field value. */
const MAX_TRANSLATION_FIELD_LENGTH = 50_000

function parseTranslationResponse(
  content: string,
  fieldKeys: readonly string[],
): Map<string, string> {
  const parsed = JSON.parse(extractJson(content)) as unknown
  // A JSON object only: an array has own index properties, so it would answer field keys such as "0".
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('translation response is not a JSON object')
  }
  const record = parsed as Record<string, unknown>
  // Own properties only, kept in a Map: a field key such as __proto__ or constructor is data, never an inherited member
  // or a prototype assignment.
  const out = new Map<string, string>()
  for (const fieldKey of fieldKeys) {
    const value = Object.hasOwn(record, fieldKey) ? record[fieldKey] : undefined
    if (typeof value !== 'string') {
      throw new Error(`missing or invalid translation for field '${fieldKey}'`)
    }
    if (value.length === 0) {
      throw new Error(`empty translation returned for field '${fieldKey}'`)
    }
    if (value.length > MAX_TRANSLATION_FIELD_LENGTH) {
      throw new Error(
        `translation for field '${fieldKey}' exceeds maximum length (${value.length} chars)`,
      )
    }
    out.set(fieldKey, value)
  }
  return out
}

/**
 * Asks one provider after the other for the fields. An answer that can't be read counts as a failure of that provider, so the next
 * one gets its turn. When the last one gave such an answer, it throws its GenerationResponseError. `onFailure` hears whether all of
 * them are down, so that the next record would fail in the same way.
 */
async function ask(
  request: AIRequest,
  chain: readonly FallbackChainEntry[],
  fieldKeys: readonly string[],
  options?: ExecuteWithFallbackOpts,
  onFailure?: (down: boolean) => void,
): Promise<{ response: AIResponse; translated: Map<string, string> }> {
  const read = new Map<AIResponse, Map<string, string>>()
  let down = 0
  const readers = chain.map((entry) => ({ ...entry, adapter: { provider: entry.adapter.provider, call: async (req: AIRequest) => {
    try {
      const response = await entry.adapter.call(req)
      try {
        read.set(response, parseTranslationResponse(response.content, fieldKeys))
      } catch {
        throw new GenerationResponseError(response.provider, unusableAnswer(response))
      }
      return response
    } catch (error) {
      if (isDown(error)) down++
      // As an error that can pass, because the chain goes on after those only.
      throw isGenerationResponseError(error) ? new TransientError(error.message, error.provider, error, error.failure) : error
    }
  } } }))
  try {
    const response = await executeWithFallback(request, readers, options)
    return { response, translated: read.get(response)! }
  } catch (error) {
    onFailure?.(down === chain.length)
    const last = error instanceof AllModelsFailedError ? error.lastError : error
    throw last instanceof TransientError && isGenerationResponseError(last.cause) ? last.cause : error
  }
}

/** What has nothing to do with the text that was sent. */
const DOWN = new Set<string | undefined>(['key_invalid', 'permission_denied', 'billing', 'quota', 'rate_limit', 'model_not_found', 'network', 'unavailable'])

const isDown = (error: unknown): boolean => error instanceof AuthError || DOWN.has(failureReasonOf(error))

/**
 * Translates a record and saves the result with `@openprim/i18n-content`. A field whose translation is up to date, or was written by
 * hand, is not sent to the model. When it fails, an older translation stays.
 */
export async function translateEntity(
  db: I18nContentDb,
  args: TranslateEntityArgs,
): Promise<EntityTranslationResult> {
  return translateRecord(db, args)
}

/** `onFailure` hears of every request that failed, and whether all providers are down. */
export async function translateRecord(
  db: I18nContentDb,
  args: TranslateEntityArgs,
  onFailure?: (down: boolean) => void,
): Promise<EntityTranslationResult> {
  const chain = [...args.fallbackChain]
  const first = chain[0]
  if (!first?.model) throw new NoAdaptersConfiguredError()
  for (const locale of args.targetLocales) {
    if (!(await isLocaleActive(db, locale))) {
      throw new UnknownLocaleError(locale)
    }
  }

  let sourceLocale: string
  let sourceFields: Record<string, string>
  try {
    const sourceResult = await args.source.getSourceText({
      entityType: args.entityType,
      entityId: args.entityId,
      fields: args.fields,
    })
    sourceLocale = sourceResult.locale
    // A field without a text, such as an empty column, has nothing to translate.
    sourceFields = Object.fromEntries(Object.entries(sourceResult.fields).filter(([, text]) => typeof text === 'string'))
  } catch {
    throw new SourceUnavailableError(args.entityType, args.entityId)
  }

  const stored = new Map((await (db as Querier<I18nContentSchema>)
    .select({ fieldKey: translationValue.fieldKey, locale: translationValue.locale, sourceHash: translationValue.sourceHash,
      status: translationValue.status, manualOverride: translationValue.manualOverride })
    .from(translationValue)
    .where(and(eq(translationValue.entityType, args.entityType), eq(translationValue.entityId, args.entityId))))
    .map((row) => [`${row.locale} ${row.fieldKey}`, row]))

  const fieldHashes = new Map<string, string>()
  for (const fieldKey of args.fields) {
    if (Object.hasOwn(sourceFields, fieldKey)) {
      fieldHashes.set(fieldKey, await hashSource(sourceFields[fieldKey]!))
    }
  }

  const skipUnchanged = args.skipUnchanged !== false
  const results: EntityTranslationResult['results'] = []

  for (const targetLocale of args.targetLocales) {
    const fieldOutcomes: FieldOutcome[] = []
    const toTranslate: Array<{ fieldKey: string; value: string; sourceHash: string }> = []

    if (targetLocale === sourceLocale) {
      for (const fieldKey of args.fields) {
        fieldOutcomes.push({ fieldKey, outcome: 'SKIPPED' })
      }
      results.push({ locale: targetLocale, fields: fieldOutcomes })
      continue
    }

    for (const fieldKey of args.fields) {
      if (!Object.hasOwn(sourceFields, fieldKey)) {
        fieldOutcomes.push({ fieldKey, outcome: 'SKIPPED' })
        continue
      }

      const sourceHash = fieldHashes.get(fieldKey)!
      const sourceValue = sourceFields[fieldKey]!

      if (sourceValue === '') {
        fieldOutcomes.push({ fieldKey, outcome: 'SKIPPED' })
        continue
      }

      const existing = stored.get(`${targetLocale} ${fieldKey}`)
      if (existing?.manualOverride || (skipUnchanged && existing?.sourceHash === sourceHash && existing.status === 'OK')) {
        fieldOutcomes.push({ fieldKey, outcome: 'SKIPPED' })
        continue
      }

      toTranslate.push({ fieldKey, value: sourceValue, sourceHash })
    }

    if (toTranslate.length === 0) {
      results.push({ locale: targetLocale, fields: fieldOutcomes })
      continue
    }

    const prompt = buildTranslationPrompt(
      sourceLocale,
      targetLocale,
      toTranslate.map((f) => ({ fieldKey: f.fieldKey, value: f.value })),
    )

    let translated: Map<string, string>
    let successfulModelId: string | null = null
    try {
      const answer = await ask(
        {
          model: first.model,
          messages: [{ role: 'user', content: prompt }],
          maxTokens: 8192,
          temperature: 0,
        },
        chain,
        toTranslate.map((f) => f.fieldKey),
        // A non-retryable error from one provider (e.g. AuthError for bad credentials)
        // should not abort the chain — other providers may still be healthy.
        { continueOnNonRetryable: true },
        onFailure,
      )
      successfulModelId = answer.response.model
      translated = answer.translated
    } catch {
      for (const item of toTranslate) {
        await markFailed(db, {
          entityType: args.entityType,
          entityId: args.entityId,
          fieldKey: item.fieldKey,
          locale: targetLocale,
          sourceHash: item.sourceHash,
          modelId: first.model,
        })
        fieldOutcomes.push({ fieldKey: item.fieldKey, outcome: 'FAILED' })
      }
      results.push({ locale: targetLocale, fields: fieldOutcomes })
      continue
    }

    for (const item of toTranslate) {
      try {
        await setTranslation(db, {
          entityType: args.entityType,
          entityId: args.entityId,
          fieldKey: item.fieldKey,
          locale: targetLocale,
          value: translated.get(item.fieldKey)!,
          sourceHash: item.sourceHash,
          modelId: successfulModelId,
          manualOverride: false,
        })
        fieldOutcomes.push({ fieldKey: item.fieldKey, outcome: 'OK' })
      } catch {
        await markFailed(db, {
          entityType: args.entityType,
          entityId: args.entityId,
          fieldKey: item.fieldKey,
          locale: targetLocale,
          sourceHash: item.sourceHash,
          modelId: successfulModelId,
        })
        fieldOutcomes.push({ fieldKey: item.fieldKey, outcome: 'FAILED' })
      }
    }

    results.push({ locale: targetLocale, fields: fieldOutcomes })
  }

  return { results }
}

/**
 * Translates field texts with no storage: the host reads the source and decides what to keep. One request through
 * `fallbackChain`, with the same prompt and parsing as translateEntity. Empty fields are not sent and come back as ''. Errors are not swallowed: the chain's AIError
 * (or AllModelsFailedError with its lastError), GenerationResponseError when the answer of the last provider is not the fields' JSON (its `failure`
 * says why: blocked, empty, truncated or invalid_json), and
 * NoAdaptersConfiguredError for an empty chain. The system message holds the library's format rules (one JSON object, the field
 * keys, placeholders kept); host `instructions`, when given, go in the user message as labelled style guidance below them, so
 * the format rules win, and the parser stays the final check.
 */
export async function translateTexts(args: TranslateTextsArgs): Promise<TranslateTextsResult> {
  const instructions = args.instructions?.trim() ?? ''
  if (instructions.length > MAX_TRANSLATION_INSTRUCTIONS_LENGTH) {
    throw new RangeError(`translation instructions exceed ${MAX_TRANSLATION_INSTRUCTIONS_LENGTH} characters (${instructions.length})`)
  }
  const chain = [...args.fallbackChain]
  const first = chain[0]
  if (!first?.model) throw new NoAdaptersConfiguredError()
  const model = first.model
  const entries = Object.entries(args.fields)
  const toTranslate = entries.filter(([, value]) => value.trim() !== '').map(([fieldKey, value]) => ({ fieldKey, value }))
  // Object.fromEntries defines own data properties, so a key such as __proto__ is kept like any other.
  if (toTranslate.length === 0) {
    return { fields: Object.fromEntries(entries.map(([fieldKey]) => [fieldKey, ''])), model, provider: first.adapter.provider }
  }
  const { response, translated } = await ask(
    {
      model,
      messages: [
        { role: 'system', content: TRANSLATION_FORMAT_RULES },
        { role: 'user', content: buildTranslationPrompt(args.sourceLocale, args.targetLocale, toTranslate, instructions === '' ? undefined : instructions) },
      ],
      maxTokens: args.maxTokens ?? 8192,
      temperature: 0,
    },
    chain,
    toTranslate.map((f) => f.fieldKey),
    args.timeoutMs === undefined ? undefined : { timeoutMs: args.timeoutMs },
  )
  const fields = Object.fromEntries(entries.map(([fieldKey]) => [fieldKey, translated.get(fieldKey) ?? '']))
  return { fields, model: response.model, provider: response.provider }
}
