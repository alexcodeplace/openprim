import { describe, expect, it, vi } from 'vitest'
import { buildHrefLangs } from './hreflang.js'

describe('@openprim/seo/hreflang', () => {
  it('buildHrefLangs emits x-default and per-locale BCP47 tags', () => {
    const links = buildHrefLangs(['en', 'he'], (locale) => `https://shop.test/${locale}/deals`)
    expect(links).toEqual(
      expect.arrayContaining([
        { hreflang: 'en', href: 'https://shop.test/en/deals' },
        { hreflang: 'he-IL', href: 'https://shop.test/he/deals' },
        { hreflang: 'x-default', href: 'https://shop.test/en/deals' },
      ]),
    )
    expect(links.filter((l) => l.hreflang === 'x-default')).toHaveLength(1)
  })

  it('takes the language you name as the default', () => {
    const links = buildHrefLangs(['he', 'en'], (locale) => `https://shop.test/${locale}`, { xDefault: 'en' })
    expect(links.find((l) => l.hreflang === 'x-default')?.href).toBe('https://shop.test/en')
  })

  it('falls back x-default to the first locale when xDefault is not in the list', () => {
    const urlFn = vi.fn((locale: 'he' | 'en') => `https://shop.test/${locale}`)
    const links = buildHrefLangs(['he', 'en'], urlFn, { xDefault: 'fr' as 'he' | 'en' })
    expect(links.find((l) => l.hreflang === 'x-default')?.href).toBe('https://shop.test/he')
    expect(urlFn).not.toHaveBeenCalledWith('fr')
  })

  it('single-locale list still emits that locale plus x-default', () => {
    const links = buildHrefLangs(['en'], (locale) => `https://shop.test/${locale}`)
    expect(links).toEqual([
      { hreflang: 'en', href: 'https://shop.test/en' },
      { hreflang: 'x-default', href: 'https://shop.test/en' },
    ])
  })

  it('unknown locale with no BCP47 mapping falls back to the raw code', () => {
    const links = buildHrefLangs(['es'], (locale) => `https://shop.test/${locale}`)
    expect(links[0]).toEqual({ hreflang: 'es', href: 'https://shop.test/es' })
  })
})
