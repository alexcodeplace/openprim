import { describe, expect, it } from 'vitest'
import { renderHead } from './head.js'

const urls = { en: 'https://example.com/about', he: 'https://example.com/he/about' }

describe('renderHead', () => {
  it('writes the whole head of a page with two languages', () => {
    expect(renderHead({
      title: 'About us', description: 'Who we are.', urls, locale: 'he', siteName: 'Example', image: 'https://example.com/team.jpg',
    })).toBe([
      '<title>About us</title>',
      '<meta name="description" content="Who we are.">',
      '<link rel="canonical" href="https://example.com/he/about">',
      '<link rel="alternate" hreflang="en" href="https://example.com/about">',
      '<link rel="alternate" hreflang="he-IL" href="https://example.com/he/about">',
      '<link rel="alternate" hreflang="x-default" href="https://example.com/about">',
      '<meta property="og:type" content="website">',
      '<meta property="og:title" content="About us">',
      '<meta property="og:description" content="Who we are.">',
      '<meta property="og:url" content="https://example.com/he/about">',
      '<meta property="og:site_name" content="Example">',
      '<meta property="og:image" content="https://example.com/team.jpg">',
      '<meta name="twitter:card" content="summary_large_image">',
    ].join('\n'))
  })

  it('leaves out what a page does not have', () => {
    expect(renderHead({ title: 'Home', urls: { en: 'https://example.com/' }, locale: 'en' })).toBe([
      '<title>Home</title>',
      '<link rel="canonical" href="https://example.com/">',
      '<meta property="og:type" content="website">',
      '<meta property="og:title" content="Home">',
      '<meta property="og:url" content="https://example.com/">',
      '<meta name="twitter:card" content="summary">',
    ].join('\n'))
  })

  it('escapes every text and address', () => {
    const text = `</title><script>alert("1")</script> & 'more'`
    const html = renderHead({ title: text, description: text, siteName: text, urls: { en: 'https://example.com/?a=1&b="2"' }, locale: 'en', image: 'https://example.com/a.jpg?w=1&h=2' })
    expect(html).not.toContain('<script')
    expect(html).toContain('<title>&lt;/title&gt;&lt;script&gt;alert(&quot;1&quot;)&lt;/script&gt; &amp; &#39;more&#39;</title>')
    expect(html).toContain('<link rel="canonical" href="https://example.com/?a=1&amp;b=&quot;2&quot;">')
    expect(html).toContain('content="https://example.com/a.jpg?w=1&amp;h=2"')
  })

  it('refuses a language without an address, and an address that is not whole', () => {
    expect(() => renderHead({ title: 'x', urls, locale: 'fr' as 'en' })).toThrow('no address for the language "fr"')
    expect(() => renderHead({ title: 'x', urls: urls as Record<string, string>, locale: 'toString' })).toThrow(RangeError)
    for (const wrong of ['/about', 'example.com', 'javascript:alert(1)', 'https://', 'https:///about', '']) {
      expect(() => renderHead({ title: 'x', urls: { ...urls, he: wrong }, locale: 'en' })).toThrow('urls.he must be a whole address')
    }
    expect(() => renderHead({ title: 'x', urls, locale: 'en', image: '/a.jpg' })).toThrow('image must be a whole address')
  })
})
