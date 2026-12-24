// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mark = { page: '/about', key: 'signed' }
const send = vi.fn(async () => new Response(null, { status: 204 }))
const sent = () => send.mock.calls.map((call) => {
  const [url, init] = call as unknown as [string, RequestInit]
  return { url, method: init.method, body: JSON.parse(String(init.body)) as unknown }
})
const set = (target: object, key: string, value: unknown) => Object.defineProperty(target, key, { configurable: true, value })
/** Node has storages of its own, which hide the ones of the page. */
const page = (globalThis as unknown as { jsdom: { window: Window } }).jsdom.window

let navigation = 'navigate'
let reportVisit: typeof import('./browser.js').reportVisit
/** Loads the script again, as every page does that a browser loads. */
const loadPage = async () => {
  vi.resetModules()
  ;({ reportVisit } = await import('./browser.js'))
}

beforeEach(async () => {
  send.mockClear()
  vi.stubGlobal('fetch', send)
  navigation = 'navigate'
  set(performance, 'getEntriesByType', () => [{ type: navigation }])
  set(document, 'visibilityState', 'visible')
  set(document, 'prerendering', false)
  set(document, 'referrer', 'https://news.example/a/private/path?mail=ada@example.test')
  set(navigator, 'webdriver', false)
  set(navigator, 'doNotTrack', null)
  set(navigator, 'globalPrivacyControl', undefined)
  history.replaceState(null, '', '/about')
  await loadPage()
})
afterEach(() => { vi.unstubAllGlobals() })

const seen = () => reportVisit({ mark, url: '/api/visit' })

describe('the report of a visit', () => {
  it('says which page was seen and which host it came from, and stores nothing', () => {
    seen()
    expect(sent()).toEqual([{ url: '/api/visit', method: 'POST', body: { ...mark, arrived: true, from: 'news.example' } }])
    expect([document.cookie, page.localStorage.length, page.sessionStorage.length]).toEqual(['', 0, 0])
  })

  it('names the campaign of a link before its host', () => {
    history.replaceState(null, '', '/about?utm_source=June+letter')
    seen()
    expect(sent()[0]!.body).toMatchObject({ arrived: true, from: 'June letter' })
  })

  it('begins no visit for somebody who comes from another page of the site', () => {
    set(document, 'referrer', `${location.origin}/other`)
    seen()
    expect(sent()[0]!.body).toMatchObject({ arrived: false, from: '' })
  })

  it.each(['reload', 'back_forward'])('begins no visit with a %s', (type) => {
    navigation = type
    seen()
    expect(sent()[0]!.body).toMatchObject({ arrived: false, from: '' })
  })

  it('begins a visit without a source for an address that was typed', () => {
    set(document, 'referrer', '')
    seen()
    expect(sent()[0]!.body).toMatchObject({ arrived: true, from: '' })
  })

  it('begins one visit in an app that changes pages without loading them', async () => {
    seen()
    reportVisit({ mark: { page: '/contact', key: 'signed' }, url: '/api/visit' })
    expect(sent().map(({ body }) => body)).toEqual([
      { ...mark, arrived: true, from: 'news.example' }, { page: '/contact', key: 'signed', arrived: false, from: '' },
    ])
    await loadPage()
    seen()
    expect(sent()[2]!.body).toMatchObject({ arrived: true })
  })

  it('waits until somebody looks at the page', () => {
    set(document, 'visibilityState', 'hidden')
    seen()
    document.dispatchEvent(new Event('visibilitychange'))
    expect(sent()).toHaveLength(0)
    set(document, 'visibilityState', 'visible')
    document.dispatchEvent(new Event('visibilitychange'))
    document.dispatchEvent(new Event('visibilitychange'))
    expect(sent()).toHaveLength(1)
  })

  it('is not sent for a page that was loaded in advance until it is shown', () => {
    set(document, 'prerendering', true)
    seen()
    document.dispatchEvent(new Event('visibilitychange'))
    expect(sent()).toHaveLength(0)
    set(document, 'prerendering', false)
    document.dispatchEvent(new Event('prerenderingchange'))
    expect(sent()).toHaveLength(1)
  })

  it.each([['doNotTrack', '1'], ['globalPrivacyControl', true], ['webdriver', true]])('is not sent by a browser with %s', (signal, value) => {
    set(navigator, signal, value)
    seen()
    expect(sent()).toHaveLength(0)
  })

  it('is not sent for a page without a mark', () => {
    reportVisit({ mark: null, url: '/api/visit' })
    expect(sent()).toHaveLength(0)
  })

  it('leaves the page alone when it can not be sent', async () => {
    send.mockRejectedValueOnce(new TypeError('no network'))
    expect(seen).not.toThrow()
    // An error that nobody catches would fail this test.
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(sent()).toHaveLength(1)
  })
})
