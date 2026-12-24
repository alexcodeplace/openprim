export type ConsentCategory = 'necessary' | 'analytics' | 'marketing' | 'preferences'

export interface ConsentState {
  categories: Record<ConsentCategory, boolean>
  recordedAt: string
  version: string
}

const CONSENT_CATEGORIES: ConsentCategory[] = ['necessary', 'analytics', 'marketing', 'preferences']

function coerceBool(raw: unknown): boolean {
  return raw === true
}

/** The state, or null when it can't be read. A category is on only when it is `true`, and `necessary` always is. */
export function parseConsent(raw: unknown): ConsentState | null {
  if (typeof raw !== 'object' || raw === null) return null
  const obj = raw as Record<string, unknown>
  if (typeof obj.recordedAt !== 'string' || typeof obj.version !== 'string') return null
  if (typeof obj.categories !== 'object' || obj.categories === null) return null

  const cats = obj.categories as Record<string, unknown>
  const categories = {} as Record<ConsentCategory, boolean>
  for (const key of CONSENT_CATEGORIES) {
    categories[key] = key in cats ? coerceBool(cats[key]) : false
  }
  categories.necessary = true

  return {
    categories,
    recordedAt: obj.recordedAt,
    version: obj.version,
  }
}

/** The state of somebody who agreed to nothing: only `necessary` is on. */
export function defaultConsent({ version = '1', now = new Date() }: { version?: string; now?: Date } = {}): ConsentState {
  return {
    categories: {
      necessary: true,
      analytics: false,
      marketing: false,
      preferences: false,
    },
    recordedAt: now.toISOString(),
    version,
  }
}

/**
 * Whether the choice still counts: made for this `version`, not in the future, and at most `maxAgeMonths` (12) old.
 * With `Infinity` it never gets too old. With `NaN`, zero or a negative number no choice counts.
 */
export function isConsentCurrent(
  state: ConsentState,
  { version, maxAgeMonths = 12, now = new Date() }: { version: string; maxAgeMonths?: number; now?: Date },
): boolean {
  const recordedAt = new Date(state.recordedAt)
  // A date that can't be read, and NaN, make a comparison false, so the choice doesn't count.
  if (state.version !== version || !(recordedAt <= now) || !(maxAgeMonths > 0)) return false
  const until = new Date(recordedAt)
  until.setUTCMonth(until.getUTCMonth() + maxAgeMonths)
  // Infinity months from now is no date and never before `now`, so that choice always counts.
  return !(until < now)
}
