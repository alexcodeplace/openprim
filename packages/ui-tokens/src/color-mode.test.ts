// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { colorModeScript, getColorMode, setColorMode, subscribeToColorMode } from './index'

const html = document.documentElement
/** Runs it as a browser does in the head of a new page. */
function openPage(mode?: string) {
  if (mode) html.dataset.mode = mode
  else delete html.dataset.mode
  const script = document.createElement('script')
  script.textContent = colorModeScript
  new Function(script.textContent)()
}

// Node has a `localStorage` of its own that needs a file, so the test brings one.
const stored = new Map<string, string>()
beforeEach(() => vi.stubGlobal('localStorage', {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => { stored.set(key, value) },
}))
afterEach(() => {
  vi.unstubAllGlobals()
  stored.clear()
  delete html.dataset.mode
})

describe('color mode', () => {
  it('shows a choice at once, and on the next page before it is drawn', () => {
    expect(getColorMode()).toBe('system')
    setColorMode('dark')
    expect(html.dataset.mode).toBe('dark')
    openPage()
    expect(getColorMode()).toBe('dark')
  })

  it('leaves the mode of the server alone until somebody chooses, also the system', () => {
    openPage('dark')
    expect(getColorMode()).toBe('dark')
    setColorMode('system')
    expect(html.dataset.mode).toBeUndefined()
    openPage('dark')
    expect(getColorMode()).toBe('system')
  })

  it('keeps the choice when Astro swaps the page', () => {
    openPage()
    setColorMode('light')
    const newDocument = document.implementation.createHTMLDocument()
    document.dispatchEvent(Object.assign(new Event('astro:before-swap'), { newDocument }))
    expect(newDocument.documentElement.dataset.mode).toBe('light')
  })

  it('tells everybody who listens, also about another tab, until the last one stops', () => {
    const first = vi.fn(), second = vi.fn()
    const stopFirst = subscribeToColorMode(first), stopSecond = subscribeToColorMode(second)
    setColorMode('dark')
    expect(first).toHaveBeenCalledOnce()
    stopFirst()
    const otherTab = (key: string, newValue: string) => window.dispatchEvent(new StorageEvent('storage', { key, newValue }))
    otherTab('something-else', 'light')
    expect(getColorMode()).toBe('dark')
    otherTab('openprim-color-mode', 'light')
    expect(getColorMode()).toBe('light')
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([1, 2])
    stopSecond()
    otherTab('openprim-color-mode', 'dark')
    expect(getColorMode()).toBe('light')
  })

  it('works for this page when the browser keeps nothing', () => {
    // A browser that forbids it throws already when somebody touches it.
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new DOMException('blocked') } })
    setColorMode('dark')
    expect(getColorMode()).toBe('dark')
    expect(() => openPage()).not.toThrow()
  })
})
