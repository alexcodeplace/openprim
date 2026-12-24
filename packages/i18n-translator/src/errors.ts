export class I18nTranslatorError extends Error {
  override readonly name: string = 'I18nTranslatorError'
  readonly _tag = 'I18nTranslatorError' as const
  constructor(readonly code: string, message: string) {
    super(message)
  }
}

export class UnknownLocaleError extends I18nTranslatorError {
  override readonly code: 'UNKNOWN_LOCALE' = 'UNKNOWN_LOCALE'
  override readonly name = 'UnknownLocaleError'
  constructor(readonly locale: string) {
    super('UNKNOWN_LOCALE', `locale '${locale}' is not active or does not exist`)
  }
}

export class SourceUnavailableError extends I18nTranslatorError {
  override readonly code: 'SOURCE_UNAVAILABLE' = 'SOURCE_UNAVAILABLE'
  override readonly name = 'SourceUnavailableError'
  constructor(
    readonly entityType: string,
    readonly entityId: string,
  ) {
    super(
      'SOURCE_UNAVAILABLE',
      `source text unavailable for ${entityType}/${entityId}`,
    )
  }
}

export class NoAdaptersConfiguredError extends I18nTranslatorError {
  override readonly code: 'NO_ADAPTERS_CONFIGURED' = 'NO_ADAPTERS_CONFIGURED'
  override readonly name = 'NoAdaptersConfiguredError'
  constructor() {
    super(
      'NO_ADAPTERS_CONFIGURED',
      'no AI adapters are configured; register at least one adapter via setAdapterFactories',
    )
  }
}
