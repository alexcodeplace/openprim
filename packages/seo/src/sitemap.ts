export interface HrefLangLink {
  hreflang: string
  href: string
}

/** One `image:image` entry of the image sitemap extension. */
export interface SitemapImage {
  loc: string
}

/** The image sitemap extension allows at most this many images per URL. */
const MAX_IMAGES_PER_URL = 1000
const INVALID_XML_CHARACTER = /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u

export interface UrlEntry {
  loc: string
  lastmod?: string
  hrefLangs?: HrefLangLink[]
  images?: SitemapImage[]
}

export interface SitemapIndexChild {
  loc: string
  lastmod?: string
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function buildUrlEntry(
  loc: string,
  options: { hrefLangs?: HrefLangLink[]; lastmod?: string; images?: SitemapImage[] } = {},
): UrlEntry {
  return {
    loc,
    ...(options.lastmod ? { lastmod: options.lastmod } : {}),
    ...(options.hrefLangs?.length ? { hrefLangs: options.hrefLangs } : {}),
    ...(options.images?.length ? { images: options.images } : {}),
  }
}

function renderHrefLangAlternates(links: HrefLangLink[]): string {
  return links
    .map(
      (link) =>
        `    <xhtml:link rel="alternate" hreflang="${escapeXml(link.hreflang)}" href="${escapeXml(link.href)}"/>`,
    )
    .join('\n')
}

function renderImages(images: SitemapImage[]): string {
  if (images.length > MAX_IMAGES_PER_URL) {
    throw new RangeError(`renderUrlSet: at most ${MAX_IMAGES_PER_URL} images per URL`)
  }
  return images
    .map(({ loc }) => {
      if (INVALID_XML_CHARACTER.test(loc)) {
        throw new RangeError('renderUrlSet: image location contains an invalid XML character')
      }
      return `    <image:image>\n      <image:loc>${escapeXml(loc)}</image:loc>\n    </image:image>`
    })
    .join('\n')
}

function renderUrlNode(entry: UrlEntry): string {
  const lines = [`  <url>`, `    <loc>${escapeXml(entry.loc)}</loc>`]
  if (entry.lastmod) lines.push(`    <lastmod>${escapeXml(entry.lastmod)}</lastmod>`)
  if (entry.hrefLangs?.length) lines.push(renderHrefLangAlternates(entry.hrefLangs))
  if (entry.images?.length) lines.push(renderImages(entry.images))
  lines.push('  </url>')
  return lines.join('\n')
}

/** Renders a `<urlset>`; the image namespace is declared only when some entry has images. */
export function renderUrlSet(urls: UrlEntry[]): string {
  const body = urls.map(renderUrlNode).join('\n')
  const imageNs = urls.some((url) => url.images?.length)
    ? ' xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"'
    : ''
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml"${imageNs}>\n${body}\n</urlset>\n`
}

export function renderSitemapIndex(children: SitemapIndexChild[]): string {
  const body = children
    .map((child) => {
      const lines = [`  <sitemap>`, `    <loc>${escapeXml(child.loc)}</loc>`]
      if (child.lastmod) lines.push(`    <lastmod>${escapeXml(child.lastmod)}</lastmod>`)
      lines.push('  </sitemap>')
      return lines.join('\n')
    })
    .join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</sitemapindex>\n`
}
