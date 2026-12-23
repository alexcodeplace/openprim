# @openprim/seo

Sitemaps, robots.txt, canonical URLs, hreflang and structured data.

More on the package page: [openprim.net/packages/seo](https://openprim.net/packages/seo)

```sh
npm install @openprim/seo
```

```ts
import { buildOrganization, renderJsonLdScript } from '@openprim/seo/jsonld'
import { buildRobotsTxt } from '@openprim/seo/robots'
import { buildUrlEntry, renderUrlSet } from '@openprim/seo/sitemap'

const sitemap = renderUrlSet([
  buildUrlEntry('https://example.com/', { lastmod: '2026-01-15' }),
  buildUrlEntry('https://example.com/about'),
])

const robots = buildRobotsTxt({
  sitemapUrl: 'https://example.com/sitemap.xml',
  disallowPaths: ['/admin'],
  groups: [{ userAgents: ['GPTBot'], disallow: ['/'] }],
})

const script = renderJsonLdScript(buildOrganization({ name: 'Example', url: 'https://example.com' }))
```

`renderHead` writes the head of a page: title, description, its address, its other languages, and what a shared link shows.

```ts
import { renderHead } from '@openprim/seo/head'

const head = renderHead({
  title: 'About us',
  description: 'Who we are.',
  urls: { en: 'https://example.com/about', he: 'https://example.com/he/about' }, // the first one is the default
  locale: 'en', // the language of this page
  siteName: 'Example',
  image: 'https://example.com/team.jpg',
})
```

Texts are escaped, so put the result into your `<head>` as it is.

Import each part by its path. `/canonical` builds page addresses, `/hreflang` links the language versions of a page, and `/gate` decides whether a page can be indexed. The structured data covers organizations, websites and breadcrumbs.
