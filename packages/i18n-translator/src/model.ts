import type { FallbackChainEntry } from '@openprim/ai'

export interface SourceTextProvider {
  getSourceText(args: {
    entityType: string
    entityId: string
    fields: readonly string[]
  }): Promise<{ locale: string; fields: Record<string, string> }>
}

export interface TranslateEntityArgs {
  entityType: string
  entityId: string
  fields: readonly string[]
  targetLocales: readonly string[]
  source: SourceTextProvider
  /** Your providers and their models, in the order to try them. */
  fallbackChain: readonly FallbackChainEntry[]
  /** `false` also translates again what is up to date. */
  skipUnchanged?: boolean
}

export interface TranslateTextsArgs {
  sourceLocale: string
  targetLocale: string
  /** Field key to source text. Keys are echoed back; an empty text is not sent. */
  fields: Readonly<Record<string, string>>
  /** Your providers and their models, in the order to try them. */
  fallbackChain: readonly FallbackChainEntry[]
  /** Per-attempt timeout (executeWithFallback's; default 30 s). */
  timeoutMs?: number
  maxTokens?: number
  /**
   * Optional host instructions for the model (the site's domain, its terms, its tone): style guidance, sent in the user message,
   * labelled, below the format rules. The library's format rules (one JSON object, the same field keys, placeholders kept) are the
   * system message and win over anything here; the parser still checks the answer. Blank or omitted: no guidance block. Trimmed;
   * at most 8,000 characters, or translateTexts rejects with a RangeError before any request.
   */
  instructions?: string
}

export interface TranslateTextsResult {
  /** Every requested key with its translation ('' for an empty source). */
  fields: Record<string, string>
  /** The model and provider that answered. */
  model: string
  provider: string
}

export type FieldOutcome = { fieldKey: string; outcome: 'OK' | 'SKIPPED' | 'FAILED' }

export type LocaleResult = { locale: string; fields: FieldOutcome[] }

export type EntityTranslationResult = { results: LocaleResult[] }
