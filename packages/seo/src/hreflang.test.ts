import { describe, expect, it, vi } from 'vitest'
import { buildHrefLangs } from './hreflang.js'

describe('@openprim/seo/hreflang', () => {
  it('buildHrefLangs emits x-default and per-locale BCP47 tags', () => {
    const links = buildHrefLangs(['en', 'he'], 'he', (locale) => `https://shop.test/${locale}/deals`)
    expect(links).toEqual(
      expect.arrayContaining([
        { hreflang: 'en', href: 'https://shop.test/en/deals' },
        { hreflang: 'he-IL', href: 'https://shop.test/he/deals' },
        { hreflang: 'x-default', href: 'https://shop.test/en/deals' },
      ]),
    )
    expect(links.filter((l) => l.hreflang === 'x-default')).toHaveLength(1)
  })

  it('every locale of a page declares the same alternates, including x-default', () => {
    const urlFn = (locale: 'he' | 'en') => (locale === 'he' ? 'https://shop.test/' : `https://shop.test/${locale}/`)
    const fromHe = buildHrefLangs(['he', 'en'], 'he', urlFn)
    const fromEn = buildHrefLangs(['he', 'en'], 'en', urlFn)
    expect(fromEn).toEqual(fromHe)
    expect(fromHe.find((l) => l.hreflang === 'x-default')?.href).toBe('https://shop.test/')
  })

  it('xDefault option picks the x-default locale independently of current', () => {
    const urlFn = (locale: 'he' | 'en') => `https://shop.test/${locale}`
    for (const current of ['he', 'en'] as const) {
      const links = buildHrefLangs(['he', 'en'], current, urlFn, { xDefault: 'en' })
      expect(links.find((l) => l.hreflang === 'x-default')?.href).toBe('https://shop.test/en')
    }
  })

  it('falls back x-default to the first locale when xDefault is not in the list', () => {
    const urlFn = vi.fn((locale: 'he' | 'en') => `https://shop.test/${locale}`)
    const links = buildHrefLangs(['he', 'en'], 'en', urlFn, { xDefault: 'fr' as 'he' | 'en' })
    expect(links.find((l) => l.hreflang === 'x-default')?.href).toBe('https://shop.test/he')
    expect(urlFn).not.toHaveBeenCalledWith('fr')
  })

  it('falls back x-default to the first locale when current is not in the list', () => {
    const links = buildHrefLangs(['en', 'he'], 'fr' as 'en' | 'he', (locale) => `https://shop.test/${locale}`)
    const xDefault = links.find((l) => l.hreflang === 'x-default')
    expect(xDefault?.href).toBe('https://shop.test/en')
  })

  it('single-locale list still emits that locale plus x-default', () => {
    const links = buildHrefLangs(['en'], 'en', (locale) => `https://shop.test/${locale}`)
    expect(links).toEqual([
      { hreflang: 'en', href: 'https://shop.test/en' },
      { hreflang: 'x-default', href: 'https://shop.test/en' },
    ])
  })

  it('unknown locale with no BCP47 mapping falls back to the raw code', () => {
    const links = buildHrefLangs(['es'], 'es', (locale) => `https://shop.test/${locale}`)
    expect(links[0]).toEqual({ hreflang: 'es', href: 'https://shop.test/es' })
  })
})
