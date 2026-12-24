import { describe, expect, it } from 'vitest'
import { buildHrefLangs } from './hreflang.js'
import { renderSitemapIndex, renderUrlSet } from './sitemap.js'

describe('@openprim/seo/sitemap', () => {
  it('renderSitemapIndex emits valid XML with entity-escaped loc values', () => {
    const xml = renderSitemapIndex([
      { loc: 'https://example.com/sitemap-posts.xml', lastmod: '2026-06-01' },
      { loc: 'https://example.com/sitemap-<nodes>.xml' },
    ])
    expect(xml).toMatch(/^<\?xml version="1.0"/)
    expect(xml).toContain('<sitemapindex')
    expect(xml).toContain('&lt;nodes&gt;')
    expect(xml).not.toContain('<nodes>')
  })

  it('renderUrlSet round-trips url entries with hreflang alternates', () => {
    const entry = {
      loc: 'https://example.com/deals?a=1&b=2',
      lastmod: '2026-06-15',
      hrefLangs: [
        { hreflang: 'en', href: 'https://example.com/en/deals' },
        { hreflang: 'he', href: 'https://example.com/he/deals' },
      ],
    }
    const xml = renderUrlSet([entry])
    expect(xml).toContain('<urlset')
    expect(xml).toContain('https://example.com/deals?a=1&amp;b=2')
    expect(xml).toContain('hreflang="en"')
    expect(xml).toContain('hreflang="he"')
  })

  it('every locale URL of a page carries identical xhtml:link alternates, including x-default', () => {
    const locales = ['he', 'en'] as const
    const urlFn = (locale: (typeof locales)[number]) =>
      locale === 'he' ? 'https://example.com/deals' : `https://example.com/${locale}/deals`
    const xml = renderUrlSet(
      locales.map((locale) => ({ loc: urlFn(locale), hrefLangs: buildHrefLangs(locales, urlFn) })),
    )
    const alternatesPerUrl = xml
      .split('<url>')
      .slice(1)
      .map((node) => node.split('\n').filter((line) => line.includes('<xhtml:link')))
    expect(alternatesPerUrl).toHaveLength(2)
    expect(alternatesPerUrl[1]).toEqual(alternatesPerUrl[0])
    expect(alternatesPerUrl[0]).toContain(
      '    <xhtml:link rel="alternate" hreflang="x-default" href="https://example.com/deals"/>',
    )
  })

  it('renderers emit a well-formed empty document for an empty array', () => {
    const urlset = renderUrlSet([])
    expect(urlset).toContain('<urlset')
    expect(urlset).toContain('</urlset>')
    expect(urlset).not.toContain('<url>')

    const index = renderSitemapIndex([])
    expect(index).toContain('<sitemapindex')
    expect(index).toContain('</sitemapindex>')
    expect(index).not.toContain('<sitemap>')
  })
})

it('refuses everything that is not a whole web address', () => {
  const ok = 'https://example.com/p'
  for (const wrong of ['javascript:alert(1)', '/about', '//example.com/p', 'data:text/html,x', '', 'https://example.com/\u0000']) {
    expect(() => renderUrlSet([{ loc: wrong }])).toThrow(RangeError)
    expect(() => renderUrlSet([{ loc: ok, hrefLangs: [{ hreflang: 'en', href: wrong }] }])).toThrow(RangeError)
    expect(() => renderUrlSet([{ loc: ok, images: [{ loc: wrong }] }])).toThrow(RangeError)
    expect(() => renderSitemapIndex([{ loc: wrong }])).toThrow(RangeError)
  }
})

describe('@openprim/seo/sitemap image entries', () => {
  it('renders image:image entries with image:loc and declares the image namespace', () => {
    const xml = renderUrlSet([
      {
        loc: 'https://example.com/listings/1',
        lastmod: '2026-12-01',
        images: [{ loc: 'https://cdn.example.com/1/a.jpg' }, { loc: 'https://cdn.example.com/1/b.jpg?w=1&h=2' }],
      },
      { loc: 'https://example.com/about' },
    ])
    expect(xml).toContain('xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"')
    expect(xml).toContain(
      [
        '  <url>',
        '    <loc>https://example.com/listings/1</loc>',
        '    <lastmod>2026-12-01</lastmod>',
        '    <image:image>',
        '      <image:loc>https://cdn.example.com/1/a.jpg</image:loc>',
        '    </image:image>',
        '    <image:image>',
        '      <image:loc>https://cdn.example.com/1/b.jpg?w=1&amp;h=2</image:loc>',
        '    </image:image>',
        '  </url>',
      ].join('\n'),
    )
    expect(xml).toContain('  <url>\n    <loc>https://example.com/about</loc>\n  </url>')
  })

  it('writes images after the hreflang alternates of the same URL', () => {
    const xml = renderUrlSet([
      {
        loc: 'https://example.com/he/p',
        hrefLangs: [{ hreflang: 'en', href: 'https://example.com/en/p' }],
        images: [{ loc: 'https://cdn.example.com/p.jpg' }],
      },
    ])
    expect(xml.indexOf('<xhtml:link')).toBeLessThan(xml.indexOf('<image:image>'))
  })

  it('omits images and the image namespace when no entry has images', () => {
    expect(renderUrlSet([{ loc: 'https://example.com/page', images: [], hrefLangs: [] }])).not.toContain('sitemap-image')
  })

  it('rejects more than 1000 images on one URL', () => {
    const images = Array.from({ length: 1001 }, (_, i) => ({ loc: `https://cdn.example.com/${i}.jpg` }))
    expect(() => renderUrlSet([{ loc: 'https://example.com/p', images }])).toThrow(RangeError)
  })

  it('refuses image locations that would make the sitemap invalid XML', () => {
    for (const character of ['\u0000', '\uD800']) {
      const entry = {
        loc: 'https://example.com/p',
        images: [{ loc: 'https://cdn.example.com/' + character + '.jpg' }],
      }
      expect(() => renderUrlSet([entry])).toThrow(RangeError)
    }
  })
})
