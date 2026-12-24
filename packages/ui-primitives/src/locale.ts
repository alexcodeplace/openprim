import * as React from 'react'

const subscribe = () => () => undefined

function ofPage(): string {
  try {
    return Intl.getCanonicalLocales(document.documentElement.lang)[0] ?? 'en-US'
  } catch {
    // No `lang`, or none that anybody knows.
    return 'en-US'
  }
}

/** Your locale, or the one of the page, from `<html lang>`. The server doesn't know that one, so its first HTML is in English. */
export function useLocale(own?: string): string {
  const page = React.useSyncExternalStore(subscribe, ofPage, () => 'en-US')
  return own ?? page
}
