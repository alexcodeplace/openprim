import { afterEach, describe, it, expect, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { isConsentCurrent, parseConsent } from '@openprim/consent'
import {
  useConsent,
  createLocalStorageConsentStorage,
  type ConsentStorage,
} from './useConsent.js'

// In-memory storage double so tests never depend on jsdom localStorage timing.
function memStorage(initial: string | null = null): ConsentStorage & { value: string | null } {
  const box = { value: initial }
  return {
    value: box.value,
    load() {
      return box.value
    },
    save(v: string) {
      box.value = v
      ;(this as { value: string | null }).value = v
    },
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

const yesterday = () => new Date(Date.now() - 86_400_000).toISOString()

describe('useConsent', () => {
  it('is not ready and has no consent on first render, then becomes ready after mount', () => {
    const storage = memStorage(null)
    const { result } = renderHook(() => useConsent({ version: '1', storage }))
    // after the mount effect has run, ready flips true, consent stays null (nothing stored)
    expect(result.current.ready).toBe(true)
    expect(result.current.consent).toBeNull()
  })

  it('hydrates a version-matched stored consent', () => {
    const stored = JSON.stringify({
      categories: { necessary: true, analytics: true, marketing: false, preferences: false },
      recordedAt: new Date(Date.now() - 86_400_000).toISOString(),
      version: '1',
    })
    const { result } = renderHook(() => useConsent({ version: '1', storage: memStorage(stored) }))
    expect(result.current.consent?.categories.analytics).toBe(true)
    expect(result.current.consent?.version).toBe('1')
  })

  it('treats a version-mismatched stored consent as absent (re-prompt)', () => {
    const stored = JSON.stringify({
      categories: { necessary: true, analytics: true, marketing: true, preferences: true },
      recordedAt: new Date(Date.now() - 86_400_000).toISOString(),
      version: '1',
    })
    const { result } = renderHook(() => useConsent({ version: '2', storage: memStorage(stored) }))
    expect(result.current.ready).toBe(true)
    expect(result.current.consent).toBeNull()
  })

  it('asks again after a year, after the months you say, or never', () => {
    const daysAgo = (days: number) => memStorage(JSON.stringify({ categories: { necessary: true }, recordedAt: new Date(Date.now() - days * 86_400_000).toISOString(), version: '1' }))
    const consentAfter = (days: number, maxAgeMonths?: number) => renderHook(() => useConsent({ version: '1', storage: daysAgo(days), maxAgeMonths })).result.current.consent
    expect(consentAfter(300)).not.toBeNull()
    expect(consentAfter(400)).toBeNull()
    expect(consentAfter(300, 6)).toBeNull()
    expect(consentAfter(4000, Infinity)).not.toBeNull()
    expect(consentAfter(-2)).toBeNull()
  })

  it('treats a corrupt stored value as no-consent (fail-safe, no throw)', () => {
    const { result } = renderHook(() =>
      useConsent({ version: '1', storage: memStorage('{not valid json') }),
    )
    expect(result.current.ready).toBe(true)
    expect(result.current.consent).toBeNull()
  })

  it('acceptAll persists every category on, forces necessary, returns the state', () => {
    const storage = memStorage(null)
    const { result } = renderHook(() => useConsent({ version: '3', storage }))
    let returned!: ReturnType<typeof result.current.acceptAll>
    act(() => {
      returned = result.current.acceptAll()
    })
    expect(returned.categories).toEqual({
      necessary: true,
      analytics: true,
      marketing: true,
      preferences: true,
    })
    expect(returned.version).toBe('3')
    expect(result.current.consent?.categories.marketing).toBe(true)
    // round-trips through parseConsent (what a server/reader would do)
    expect(parseConsent(JSON.parse(storage.value as string))?.categories.analytics).toBe(true)
  })

  it('acceptAll says yes only to the categories that you say were shown', () => {
    const storage = memStorage(null)
    const { result } = renderHook(() => useConsent({ version: '1', storage }))
    act(() => {
      result.current.acceptAll(['analytics'])
    })
    const expected = { necessary: true, analytics: true, marketing: false, preferences: false }
    expect(result.current.consent?.categories).toEqual(expected)
    expect(JSON.parse(storage.value as string).categories).toEqual(expected)
    act(() => {
      result.current.acceptAll([])
    })
    expect(result.current.consent?.categories).toEqual({ ...expected, analytics: false })
  })

  it('rejectAll persists only necessary on', () => {
    const storage = memStorage(null)
    const { result } = renderHook(() => useConsent({ version: '1', storage }))
    act(() => {
      result.current.rejectAll()
    })
    expect(result.current.consent?.categories).toEqual({
      necessary: true,
      analytics: false,
      marketing: false,
      preferences: false,
    })
  })

  it('save forces necessary:true even when the caller passes necessary:false', () => {
    const storage = memStorage(null)
    const { result } = renderHook(() => useConsent({ version: '1', storage }))
    act(() => {
      result.current.save({
        necessary: false,
        analytics: true,
        marketing: false,
        preferences: false,
      })
    })
    expect(result.current.consent?.categories.necessary).toBe(true)
    expect(result.current.consent?.categories.analytics).toBe(true)
  })

  it('createLocalStorageConsentStorage does not throw at construction and survives load when localStorage throws', () => {
    const spy = vi.spyOn(window.localStorage, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    const storage = createLocalStorageConsentStorage('test-key')
    expect(spy).not.toHaveBeenCalled()
    expect(storage.load()).toBeNull()
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('is not ready in the first render, also when a choice is stored', () => {
    const stored = JSON.stringify({ categories: { analytics: true }, recordedAt: yesterday(), version: '1' })
    const storage = memStorage(stored)
    const seen: Array<[boolean, boolean]> = []
    renderHook(() => {
      const { ready, consent } = useConsent({ version: '1', storage })
      seen.push([ready, consent !== null])
    })
    expect(seen[0]).toEqual([false, false])
    expect(seen.at(-1)).toEqual([true, true])
  })

  it('reads nothing while rendering on a server', () => {
    const load = vi.fn(() => null)
    const local = vi.spyOn(window.localStorage, 'getItem')
    function Probe({ storage }: { storage?: ConsentStorage }) {
      return <p>{String(useConsent({ version: '1', storage }).ready)}</p>
    }
    expect(renderToString(<Probe storage={{ load, save() {} }} />)).toBe('<p>false</p>')
    expect(renderToString(<Probe />)).toBe('<p>false</p>')
    expect(load).not.toHaveBeenCalled()
    expect(local).not.toHaveBeenCalled()
  })

  it('takes storage that fails as no choice, and keeps a new choice for the page', () => {
    const storage: ConsentStorage = {
      load() {
        throw new Error('blocked')
      },
      save() {
        throw new Error('blocked')
      },
    }
    const { result } = renderHook(() => useConsent({ version: '1', storage }))
    expect(result.current).toMatchObject({ ready: true, consent: null })
    act(() => {
      expect(result.current.acceptAll().categories.analytics).toBe(true)
    })
    expect(result.current.consent?.categories.analytics).toBe(true)
  })

  it('keeps the choice in localStorage under openprim-consent, where it was before', () => {
    window.localStorage.setItem(
      'openprim-consent',
      JSON.stringify({ categories: { analytics: true }, recordedAt: yesterday(), version: '1' }),
    )
    const { result } = renderHook(() => useConsent({ version: '1' }))
    expect(result.current.consent?.categories.analytics).toBe(true)
    act(() => {
      result.current.rejectAll()
    })
    expect(parseConsent(JSON.parse(window.localStorage.getItem('openprim-consent')!))?.categories.analytics).toBe(false)
  })

  it('createLocalStorageConsentStorage keeps the value under its key, and does not throw when saving fails', () => {
    const storage = createLocalStorageConsentStorage('test-key')
    expect(storage.load()).toBeNull()
    storage.save('first')
    expect(storage.load()).toBe('first')
    expect(window.localStorage.getItem('test-key')).toBe('first')
    vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('full')
    })
    expect(() => storage.save('second')).not.toThrow()
    expect(storage.load()).toBe('first')
  })

  it('works with a cookie that a server reads', () => {
    const storage: ConsentStorage = {
      load() {
        const value = document.cookie.split('; ').find((cookie) => cookie.startsWith('consent='))?.slice('consent='.length)
        return value ? decodeURIComponent(value) : null
      },
      save(value) {
        document.cookie = `consent=${encodeURIComponent(value)}; path=/; max-age=31536000; samesite=lax`
      },
    }
    const { result } = renderHook(() => useConsent({ version: '1', storage }))
    act(() => {
      result.current.save({ necessary: true, analytics: true, marketing: false, preferences: false })
    })
    expect(renderHook(() => useConsent({ version: '1', storage })).result.current.consent).toEqual(result.current.consent)

    const sent = decodeURIComponent(document.cookie.slice('consent='.length))
    const onServer = parseConsent(JSON.parse(sent))!
    expect(isConsentCurrent(onServer, { version: '1' })).toBe(true)
    expect(onServer.categories).toEqual({ necessary: true, analytics: true, marketing: false, preferences: false })

    document.cookie = 'consent=%E0%A4%A; path=/'
    expect(renderHook(() => useConsent({ version: '1', storage })).result.current).toMatchObject({ ready: true, consent: null })
    document.cookie = 'consent=; path=/; max-age=0'
  })
})
