const LOCALE_BCP47: Record<string, string> = {
  en: 'en',
  he: 'he-IL',
  ar: 'ar',
  ru: 'ru',
  fr: 'fr-FR',
  de: 'de-DE',
}

export interface HrefLangAlternate {
  hreflang: string
  href: string
}

export interface BuildHrefLangsOptions<L extends string> {
  /** Locale whose URL is declared as `x-default`. Defaults to `locales[0]`. */
  xDefault?: L
}

/** The addresses of one page in all of its languages. Write the same list on each of them. */
export function buildHrefLangs<L extends string>(
  locales: readonly L[],
  urlFn: (locale: L) => string,
  options: BuildHrefLangsOptions<L> = {},
): HrefLangAlternate[] {
  const links: HrefLangAlternate[] = locales.map((locale) => ({
    hreflang: LOCALE_BCP47[locale] ?? locale,
    href: urlFn(locale),
  }))

  const { xDefault } = options
  const defaultLocale = xDefault !== undefined && locales.includes(xDefault) ? xDefault : locales[0]
  if (defaultLocale) {
    links.push({ hreflang: 'x-default', href: urlFn(defaultLocale) })
  }

  return links
}
