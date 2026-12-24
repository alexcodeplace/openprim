import { describe, expect, it } from 'vitest'
import { defaultConsent, isConsentCurrent, parseConsent, type ConsentState } from './index.js'

describe('parseConsent', () => {
  it('parses a valid consent blob', () => {
    const parsed = parseConsent({
      categories: { necessary: true, analytics: true, marketing: false, preferences: false },
      recordedAt: '2026-06-18T00:00:00Z',
      version: '1',
    })
    expect(parsed?.categories.analytics).toBe(true)
    expect(parsed?.recordedAt).toBe('2026-06-18T00:00:00Z')
  })

  it('returns null for garbage input without throwing', () => {
    for (const raw of [null, 42, 'x', {}, { categories: {} }]) {
      expect(parseConsent(raw)).toBeNull()
    }
  })

  it('parseConsent forces necessary:true even when the blob sets it false', () => {
    const parsed = parseConsent({
      categories: { necessary: false, analytics: true },
      recordedAt: '2026-06-18T00:00:00Z',
      version: '1',
    })
    expect(parsed?.categories.necessary).toBe(true)
  })

  it('drops unknown consent categories', () => {
    const parsed = parseConsent({
      categories: { necessary: true, analytics: false, tracking: true },
      recordedAt: '2026-06-18T00:00:00Z',
      version: '1',
    })
    expect(parsed).not.toBeNull()
    expect(Object.keys(parsed!.categories)).not.toContain('tracking')
  })

  it('turns a category on only when it is true, and not for a value that looks like it', () => {
    const parsed = parseConsent({
      categories: { analytics: 'true', marketing: 1, preferences: {} },
      recordedAt: '2026-06-18T00:00:00Z',
      version: '1',
    })
    expect(parsed?.categories).toEqual({ necessary: true, analytics: false, marketing: false, preferences: false })
  })

  it('returns null when recordedAt or version are missing or non-string', () => {
    expect(
      parseConsent({ categories: { necessary: true }, recordedAt: 1, version: '1' }),
    ).toBeNull()
    expect(parseConsent({ categories: { necessary: true }, recordedAt: 'x', version: 1 })).toBeNull()
    expect(parseConsent({ categories: { necessary: true } })).toBeNull()
  })
})

describe('defaultConsent', () => {
  it('opts out of non-necessary categories (privacy-by-default)', () => {
    const d = defaultConsent()
    expect(d.categories).toEqual({
      necessary: true,
      analytics: false,
      marketing: false,
      preferences: false,
    })
    expect(d.recordedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(d.version).toBeTruthy()
  })

  it('returns a fresh ConsentState shape each call', () => {
    const a: ConsentState = defaultConsent()
    const b = defaultConsent()
    expect(a).not.toBe(b)
    expect(a.categories).not.toBe(b.categories)
  })

  it('has the version and the time that you give', () => {
    const state = defaultConsent({ version: '2026-01', now: new Date('2026-06-18T10:00:00Z') })
    expect(state).toMatchObject({ version: '2026-01', recordedAt: '2026-06-18T10:00:00.000Z' })
  })
})

describe('isConsentCurrent', () => {
  const recorded = (recordedAt: string): ConsentState => ({ ...defaultConsent({ version: '2' }), recordedAt })
  const current = (recordedAt: string, now: string, maxAgeMonths?: number) =>
    isConsentCurrent(recorded(recordedAt), { version: '2', maxAgeMonths, now: new Date(now) })

  it('counts a choice that is at most 12 months old', () => {
    expect(current('2026-06-18T10:00:00.000Z', '2026-06-18T10:00:00.000Z')).toBe(true)
    expect(current('2026-06-18T10:00:00.000Z', '2027-06-18T10:00:00.000Z')).toBe(true)
    expect(current('2026-06-18T10:00:00.000Z', '2027-06-18T10:00:00.001Z')).toBe(false)
  })

  it('takes the months that you give', () => {
    expect(current('2026-06-18T10:00:00Z', '2026-12-18T10:00:00Z', 6)).toBe(true)
    expect(current('2026-06-18T10:00:00Z', '2026-12-19T10:00:00Z', 6)).toBe(false)
    expect(current('2026-06-18T10:00:00Z', '2028-06-18T10:00:00Z', 24)).toBe(true)
  })

  it('does not count a choice for another version', () => {
    const state = recorded('2026-06-18T10:00:00Z')
    const now = new Date('2026-06-19T10:00:00Z')
    expect(isConsentCurrent(state, { version: '2', now })).toBe(true)
    expect(isConsentCurrent(state, { version: '3', now })).toBe(false)
  })

  it('does not count a choice from the future', () => {
    expect(current('2026-06-18T10:00:00.001Z', '2026-06-18T10:00:00.000Z')).toBe(false)
  })

  it('does not count a choice when a date or the months can not be read', () => {
    expect(current('last summer', '2026-06-18T10:00:00Z')).toBe(false)
    expect(current('2026-06-18T10:00:00Z', 'today')).toBe(false)
    expect(current('2026-06-18T10:00:00Z', '2026-06-19T10:00:00Z', NaN)).toBe(false)
  })

  it('counts a choice of any age with Infinity, when the rest of it is right', () => {
    expect(current('1990-01-01T00:00:00Z', '2026-06-18T10:00:00Z', Infinity)).toBe(true)
    expect(current('2026-06-19T10:00:00Z', '2026-06-18T10:00:00Z', Infinity)).toBe(false)
    expect(current('last summer', '2026-06-18T10:00:00Z', Infinity)).toBe(false)
    expect(isConsentCurrent(recorded('1990-01-01T00:00:00Z'), { version: '3', maxAgeMonths: Infinity })).toBe(false)
  })

  it('counts no choice with zero or fewer months, not even a new one', () => {
    for (const months of [0, -1, -Infinity]) {
      expect(current('2026-06-18T10:00:00Z', '2026-06-18T10:00:00Z', months)).toBe(false)
    }
  })

  it('takes the time of now when you give none, and leaves the state as it is', () => {
    const state = defaultConsent({ version: '2' })
    const before = structuredClone(state)
    expect(isConsentCurrent(state, { version: '2' })).toBe(true)
    expect(isConsentCurrent(recorded('2020-01-01T00:00:00Z'), { version: '2' })).toBe(false)
    expect(state).toEqual(before)
  })
})
