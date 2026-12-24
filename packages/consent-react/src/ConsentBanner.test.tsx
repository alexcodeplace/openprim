import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { useEffect, useState } from 'react'
import { ConsentBanner, useConsent, type ConsentState, type ConsentStorage } from './index.js'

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

describe('ConsentBanner', () => {
  it('renders when no consent is stored', () => {
    render(<ConsentBanner version="1" storage={memStorage(null)} />)
    expect(screen.getByRole('region', { name: /cookie/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: /accept all/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: /reject all/i })).toBeTruthy()
  })

  it('does not render once a version-matched consent is stored', () => {
    const stored = JSON.stringify({
      categories: { necessary: true, analytics: false, marketing: false, preferences: false },
      recordedAt: new Date(Date.now() - 86_400_000).toISOString(),
      version: '1',
    })
    const { container } = render(<ConsentBanner version="1" storage={memStorage(stored)} />)
    expect(container.querySelector('[role="region"]')).toBeNull()
  })

  it('renders (re-consent) when open=true even with stored consent', () => {
    const stored = JSON.stringify({
      categories: { necessary: true, analytics: true, marketing: true, preferences: true },
      recordedAt: new Date(Date.now() - 86_400_000).toISOString(),
      version: '1',
    })
    render(<ConsentBanner version="1" storage={memStorage(stored)} open />)
    expect(screen.getByRole('region', { name: /cookie/i })).toBeTruthy()
  })

  it('the necessary checkbox is checked and disabled (always-on, not editable)', () => {
    render(<ConsentBanner version="1" storage={memStorage(null)} />)
    const necessary = screen.getByRole('checkbox', { name: /strictly necessary/i }) as HTMLInputElement
    expect(necessary.checked).toBe(true)
    expect(necessary.disabled).toBe(true)
  })

  it('non-necessary boxes start unchecked (privacy-by-default)', () => {
    render(<ConsentBanner version="1" storage={memStorage(null)} />)
    const analytics = screen.getByRole('checkbox', { name: /analytics/i }) as HTMLInputElement
    expect(analytics.checked).toBe(false)
  })

  it('Accept all persists all-on, fires onChange, and hides the banner', () => {
    const storage = memStorage(null)
    const onChange = vi.fn()
    render(<ConsentBanner version="1" storage={storage} onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: /accept all/i }))
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange.mock.calls[0]![0].categories.marketing).toBe(true)
    expect(JSON.parse(storage.value as string).categories.analytics).toBe(true)
    // banner hides after persisting
    expect(screen.queryByRole('region', { name: /cookie/i })).toBeNull()
  })

  it('Accept all persists even when onChange is omitted (no short-circuit)', () => {
    // onChange is an optional prop; a host may omit it. Persistence MUST NOT depend on it
    // (`onChange?.(acceptAll())` would never run acceptAll when onChange is nullish). Spec §5.3.
    const storage = memStorage(null)
    render(<ConsentBanner version="1" storage={storage} />)
    fireEvent.click(screen.getByRole('button', { name: /accept all/i }))
    expect(storage.value).not.toBeNull()
    expect(JSON.parse(storage.value as string).categories.marketing).toBe(true)
  })

  it('Reject all persists even when onChange is omitted (no short-circuit)', () => {
    const storage = memStorage(null)
    render(<ConsentBanner version="1" storage={storage} />)
    fireEvent.click(screen.getByRole('button', { name: /reject all/i }))
    expect(storage.value).not.toBeNull()
    expect(JSON.parse(storage.value as string).categories.analytics).toBe(false)
  })

  it('Reject all persists only necessary on', () => {
    const storage = memStorage(null)
    const onChange = vi.fn()
    render(<ConsentBanner version="1" storage={storage} onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: /reject all/i }))
    expect(onChange.mock.calls[0]![0].categories).toEqual({
      necessary: true,
      analytics: false,
      marketing: false,
      preferences: false,
    })
  })

  it('Save preferences persists the current checkbox selection', () => {
    const storage = memStorage(null)
    render(<ConsentBanner version="1" storage={storage} />)
    fireEvent.click(screen.getByRole('checkbox', { name: /analytics/i }))
    fireEvent.click(screen.getByRole('button', { name: /save preferences/i }))
    const saved = JSON.parse(storage.value as string)
    expect(saved.categories.analytics).toBe(true)
    expect(saved.categories.marketing).toBe(false)
  })

  it('shows with storage that fails, and still tells onChange what was chosen', () => {
    const fail = () => {
      throw new Error('blocked')
    }
    const onChange = vi.fn()
    render(<ConsentBanner version="1" storage={{ load: fail, save: fail }} onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: /reject all/i }))
    expect(onChange.mock.calls[0]![0].categories.analytics).toBe(false)
    expect(screen.queryByRole('region', { name: /cookie/i })).toBeNull()
  })

  it('has "Reject all" as a button right after "Accept all"', () => {
    render(<ConsentBanner version="1" storage={memStorage(null)} />)
    const accept = screen.getByRole('button', { name: /accept all/i })
    expect(accept.nextElementSibling).toBe(screen.getByRole('button', { name: /reject all/i }))
  })

  it('lets an app load analytics after a yes, now or on an earlier visit, and not before', () => {
    const loadAnalytics = vi.fn()
    const storage = memStorage(null)
    function Cookies() {
      const { consent } = useConsent({ version: '1', storage })
      const [choice, setChoice] = useState<ConsentState>()
      const allowed = (choice ?? consent)?.categories.analytics === true
      useEffect(() => {
        if (allowed) loadAnalytics()
      }, [allowed])
      return <ConsentBanner version="1" storage={storage} onChange={setChoice} />
    }
    const first = render(<Cookies />)
    expect(loadAnalytics).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /accept all/i }))
    expect(loadAnalytics).toHaveBeenCalledTimes(1)
    first.unmount()
    render(<Cookies />)
    expect(loadAnalytics).toHaveBeenCalledTimes(2)
  })

  it('renders a policy link when policyHref is set', () => {
    render(<ConsentBanner version="1" storage={memStorage(null)} policyHref="/privacy" />)
    const link = screen.getByRole('link', { name: /privacy policy/i }) as HTMLAnchorElement
    expect(link.getAttribute('href')).toBe('/privacy')
  })

  it('keeps an absolute http(s) policyHref', () => {
    render(
      <ConsentBanner
        version="1"
        storage={memStorage(null)}
        policyHref="https://example.com/privacy"
      />,
    )
    const link = screen.getByRole('link', { name: /privacy policy/i }) as HTMLAnchorElement
    expect(link.getAttribute('href')).toBe('https://example.com/privacy')
  })

  it('drops a javascript: policyHref (no href-execution sink) — link is not rendered', () => {
    // An adopter may bind policyHref from a CMS field; React does not strip dangerous schemes.
    // A javascript:/data:/vbscript: scheme must be rejected so no executable href reaches the DOM.
    render(
      <ConsentBanner
        version="1"
        storage={memStorage(null)}
        // eslint-disable-next-line no-script-url
        policyHref="javascript:alert(document.cookie)"
      />,
    )
    expect(screen.queryByRole('link', { name: /privacy policy/i })).toBeNull()
  })

  it('keeps a mailto: policyHref, and drops data: and vbscript:', () => {
    const link = (policyHref: string) => {
      const { unmount } = render(<ConsentBanner version="1" storage={memStorage(null)} policyHref={policyHref} />)
      const href = screen.queryByRole('link', { name: /privacy policy/i })?.getAttribute('href')
      unmount()
      return href
    }
    expect(link('mailto:privacy@example.com')).toBe('mailto:privacy@example.com')
    expect(link('data:text/html,<script>alert(1)</script>')).toBeUndefined()
    expect(link(' VBScript:msgbox(1)')).toBeUndefined()
  })

  it('drops a javascript: scheme even with embedded control/whitespace chars', () => {
    render(
      <ConsentBanner
        version="1"
        storage={memStorage(null)}
        policyHref={'java\tscript:alert(1)'}
      />,
    )
    expect(screen.queryByRole('link', { name: /privacy policy/i })).toBeNull()
  })

  it('only shows the categories passed in `categories`', () => {
    render(<ConsentBanner version="1" storage={memStorage(null)} categories={['analytics']} />)
    expect(screen.queryByRole('checkbox', { name: /marketing/i })).toBeNull()
    expect(screen.getByRole('checkbox', { name: /analytics/i })).toBeTruthy()
  })

  const storedChoice = (categories: Partial<ConsentState['categories']>) =>
    memStorage(JSON.stringify({ categories, recordedAt: new Date(Date.now() - 86_400_000).toISOString(), version: '1' }))
  const isChecked = (name: RegExp) => (screen.getByRole('checkbox', { name }) as HTMLInputElement).checked

  it('Accept all says no to a category that is not shown', () => {
    const storage = memStorage(null)
    const onChange = vi.fn()
    render(<ConsentBanner version="1" storage={storage} categories={['analytics']} onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: /accept all/i }))
    const expected = { necessary: true, analytics: true, marketing: false, preferences: false }
    expect(onChange.mock.calls[0]![0].categories).toEqual(expected)
    expect(JSON.parse(storage.value as string).categories).toEqual(expected)
  })

  it('starts from the stored choice when it is opened again, which arrives after the first render', () => {
    const storage = storedChoice({ analytics: true })
    const banner = <ConsentBanner version="1" storage={storage} open />
    // Only the necessary one is on in the first render, because nothing is read yet.
    expect(renderToString(banner).match(/checked=""/g)).toHaveLength(1)
    render(banner)
    expect(isChecked(/analytics/i)).toBe(true)
    expect(isChecked(/marketing/i)).toBe(false)
    fireEvent.click(screen.getByRole('checkbox', { name: /marketing/i }))
    fireEvent.click(screen.getByRole('button', { name: /save preferences/i }))
    expect(JSON.parse(storage.value as string).categories).toEqual({
      necessary: true,
      analytics: true,
      marketing: true,
      preferences: false,
    })
  })

  it('forgets what was clicked when it closes without a choice, and after a choice', () => {
    const storage = storedChoice({ analytics: true })
    const { rerender } = render(<ConsentBanner version="1" storage={storage} open />)
    fireEvent.click(screen.getByRole('checkbox', { name: /analytics/i }))
    expect(isChecked(/analytics/i)).toBe(false)
    rerender(<ConsentBanner version="1" storage={storage} />)
    expect(screen.queryByRole('region', { name: /cookie/i })).toBeNull()
    rerender(<ConsentBanner version="1" storage={storage} open />)
    expect(isChecked(/analytics/i)).toBe(true)

    fireEvent.click(screen.getByRole('checkbox', { name: /marketing/i }))
    fireEvent.click(screen.getByRole('button', { name: /reject all/i }))
    expect(isChecked(/analytics/i)).toBe(false)
    expect(isChecked(/marketing/i)).toBe(false)
  })

  it('Save preferences does not keep a yes for a category that is not shown', () => {
    const storage = storedChoice({ analytics: true, marketing: true })
    render(<ConsentBanner version="1" storage={storage} categories={['analytics']} open />)
    fireEvent.click(screen.getByRole('button', { name: /save preferences/i }))
    const saved = JSON.parse(storage.value as string)
    expect(saved.categories.analytics).toBe(true)
    expect(saved.categories.marketing).toBe(false)
  })

  it('has a legend that labels can replace', () => {
    const { rerender } = render(<ConsentBanner version="1" storage={memStorage(null)} />)
    expect(screen.getByRole('group', { name: 'Cookie categories' })).toBeTruthy()
    rerender(<ConsentBanner version="1" storage={memStorage(null)} labels={{ legend: 'Your choice' }} />)
    expect(screen.getByRole('group', { name: 'Your choice' })).toBeTruthy()
    expect(screen.queryByText('Cookie categories')).toBeNull()
  })

  it('renders nothing during SSR (no storage access in render; ready=false → null), even with stored consent', () => {
    // renderToString runs no effects → ready stays false → show=false → null output. This proves the
    // banner is SSR-stable: server render and first client render both produce null (no hydration mismatch).
    const stored = JSON.stringify({
      categories: { necessary: true, analytics: false, marketing: false, preferences: false },
      recordedAt: new Date(Date.now() - 86_400_000).toISOString(),
      version: '1',
    })
    expect(renderToString(<ConsentBanner version="1" storage={memStorage(stored)} />)).toBe('')
  })
})
