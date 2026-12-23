import { buildHrefLangs } from './hreflang.js'

export interface HeadInput<L extends string = string> {
  /** For the browser tab, the search results and a shared link. */
  title: string
  description?: string
  /** The whole address of this page in each of its languages. The first one is for visitors who speak none of them. */
  urls: Readonly<Record<L, string>>
  /** The language of this copy of the page. */
  locale: NoInfer<L>
  siteName?: string
  /** The whole address of the picture that a shared link shows. */
  image?: string
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (character) => ESCAPES[character]!)

function assertWhole(address: string, field: string): void {
  if (!/^https?:\/\/[^\s/]\S*$/i.test(address)) throw new RangeError(`renderHead: ${field} must be a whole address, such as https://example.com/about`)
}

const meta = (kind: 'name' | 'property', name: string, content: string | undefined): string[] =>
  content ? [`<meta ${kind}="${name}" content="${escapeHtml(content)}">`] : []

/** Title, description, address, language links and what a shared link shows, as HTML for your `<head>`. All texts are escaped. */
export function renderHead<L extends string>({ title, description, urls, locale, siteName, image }: HeadInput<L>): string {
  if (!Object.hasOwn(urls, locale)) throw new RangeError(`renderHead: urls has no address for the language "${locale}"`)
  const locales = Object.keys(urls) as L[]
  for (const each of locales) assertWhole(urls[each], `urls.${each}`)
  if (image) assertWhole(image, 'image')
  const languages = locales.length > 1 ? buildHrefLangs(locales, locale, (each) => urls[each]) : []

  return [
    `<title>${escapeHtml(title)}</title>`,
    ...meta('name', 'description', description),
    `<link rel="canonical" href="${escapeHtml(urls[locale])}">`,
    ...languages.map(({ hreflang, href }) => `<link rel="alternate" hreflang="${escapeHtml(hreflang)}" href="${escapeHtml(href)}">`),
    ...meta('property', 'og:type', 'website'),
    ...meta('property', 'og:title', title),
    ...meta('property', 'og:description', description),
    ...meta('property', 'og:url', urls[locale]),
    ...meta('property', 'og:site_name', siteName),
    ...meta('property', 'og:image', image),
    ...meta('name', 'twitter:card', image ? 'summary_large_image' : 'summary'),
  ].join('\n')
}
