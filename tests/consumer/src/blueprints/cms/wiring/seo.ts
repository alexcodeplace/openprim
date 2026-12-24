/**
 * cms blueprint · wiring seam for `@openprim/seo`.
 *
 * Thin host glue projecting a published ContentEntry into indexability + discoverability metadata.
 * Uses only real seo subpath exports — no invented module API.
 */
import type { ContentEntry } from '@openprim/content'
import { getCanonicalOrigin } from '@openprim/seo/canonical'
import { isIndexable, robotsValue } from '@openprim/seo/gate'
import { buildBreadcrumbList, serializeJsonLd } from '@openprim/seo/jsonld'
import type { UrlEntry } from '@openprim/seo/sitemap'

export type CmsSiteConfig = {
  subdomain: string
  baseDomain: string
  customDomain?: string
  indexingEnabled: boolean
}

export type EntrySeoMetadata = {
  robots: 'index,follow' | 'noindex,nofollow'
  canonicalUrl: string
  sitemapEntry: UrlEntry
  jsonLd: string
}

function entryPath(entry: ContentEntry): string {
  return `/${entry.type}/${entry.slug}`
}

/** Project a content entry into SEO metadata the host renders (robots, canonical, sitemap, JSON-LD). */
export function projectEntrySeo(entry: ContentEntry, site: CmsSiteConfig): EntrySeoMetadata {
  const origin = getCanonicalOrigin({
    subdomain: site.subdomain,
    baseDomain: site.baseDomain,
    customDomain: site.customDomain,
  })
  const canonicalUrl = `${origin}${entryPath(entry)}`
  const indexable = isIndexable({ indexingEnabled: site.indexingEnabled }, { published: entry.status === 'published' })
  const robots = robotsValue(indexable)
  const sitemapEntry = { loc: canonicalUrl, lastmod: entry.updatedAt.toISOString() }
  const jsonLd = serializeJsonLd(
    buildBreadcrumbList([
      { name: 'Home', url: origin },
      { name: entry.title, url: canonicalUrl },
    ]),
  )
  return { robots, canonicalUrl, sitemapEntry, jsonLd }
}
