import { useCallback, useEffect, useState } from 'react'
import {
  isConsentCurrent,
  parseConsent,
  type ConsentCategory,
  type ConsentState,
} from '@openprim/consent'

/**
 * Persistence seam for consent. Sync (localStorage/cookie are sync) — an async seam would force
 * loading-state complexity for an adapter that does not exist (YAGNI). Inject a custom impl for
 * cookie/server persistence; the default below uses localStorage.
 */
export interface ConsentStorage {
  load(): string | null
  save(value: string): void
}

const DEFAULT_KEY = 'openprim-consent'

/**
 * Default localStorage-backed storage. LAZY: constructs with no `localStorage` access (safe to evaluate
 * as a default during SSR); touches `window.localStorage` only inside load()/save(), each guarded so a
 * SecurityError (storage disabled / private mode) degrades to null / no-op, never a throw.
 */
export function createLocalStorageConsentStorage(key: string = DEFAULT_KEY): ConsentStorage {
  return {
    load() {
      try {
        return window.localStorage.getItem(key)
      } catch {
        return null
      }
    },
    save(value: string) {
      try {
        window.localStorage.setItem(key, value)
      } catch {
        // storage unavailable — consent simply not persisted; never throw
      }
    },
  }
}

export interface UseConsentOptions {
  /** The CONFIGURED policy version. Stored consent whose version ≠ this is treated as absent (re-prompt). */
  version: string
  /** After this many months the visitor is asked again. 12 when you leave it out, `Infinity` for never. */
  maxAgeMonths?: number
  /** Defaults to a localStorage-backed store. */
  storage?: ConsentStorage
}

export interface UseConsentResult {
  /** false during SSR + first client render; true after the mount effect (prevents hydration mismatch). */
  ready: boolean
  /** The stored choice while it still counts, else null. */
  consent: ConsentState | null
  save(categories: Record<ConsentCategory, boolean>): ConsentState
  /** Says yes to the categories that the visitor was shown, and no to the others. All of them when you leave it out. */
  acceptAll(shown?: ConsentCategory[]): ConsentState
  rejectAll(): ConsentState
}

/** The stored choice while it still counts. Storage that fails, or a value that can't be read, is no choice. */
function readStored(storage: ConsentStorage, version: string, maxAgeMonths?: number): ConsentState | null {
  let raw: string | null
  try {
    raw = storage.load()
  } catch {
    return null
  }
  if (raw == null) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  const state = parseConsent(parsed)
  return state && isConsentCurrent(state, { version, maxAgeMonths }) ? state : null
}

export function useConsent(options: UseConsentOptions): UseConsentResult {
  const { version, maxAgeMonths } = options
  // Stable storage instance; lazy initializer runs once, no localStorage touch at construction.
  const [storage] = useState<ConsentStorage>(
    () => options.storage ?? createLocalStorageConsentStorage(),
  )
  const [ready, setReady] = useState(false)
  const [consent, setConsent] = useState<ConsentState | null>(null)

  // SSR-safe: never read storage during render. First SSR + first client render are byte-identical
  // (ready=false, consent=null). Hydrate after mount.
  useEffect(() => {
    setConsent(readStored(storage, version, maxAgeMonths))
    setReady(true)
  }, [storage, version, maxAgeMonths])

  const persist = useCallback(
    (categories: Record<ConsentCategory, boolean>): ConsentState => {
      const state: ConsentState = {
        categories: { ...categories, necessary: true },
        recordedAt: new Date().toISOString(),
        version,
      }
      try {
        storage.save(JSON.stringify(state))
      } catch {
        // The choice counts until the page is left, and the visitor is asked again on the next one.
      }
      setConsent(state)
      return state
    },
    [storage, version],
  )

  const save = useCallback(
    (categories: Record<ConsentCategory, boolean>) => persist(categories),
    [persist],
  )
  const acceptAll = useCallback(
    (shown: ConsentCategory[] = ['analytics', 'marketing', 'preferences']) =>
      persist({
        necessary: true,
        analytics: shown.includes('analytics'),
        marketing: shown.includes('marketing'),
        preferences: shown.includes('preferences'),
      }),
    [persist],
  )
  const rejectAll = useCallback(
    () => persist({ necessary: true, analytics: false, marketing: false, preferences: false }),
    [persist],
  )

  return { ready, consent, save, acceptAll, rejectAll }
}
