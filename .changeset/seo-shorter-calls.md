---
"@openprim/seo": minor
---

Two calls take only what they use.

| Before | After |
|---|---|
| `buildUrlEntry(loc, { lastmod, hrefLangs, images })` from `@openprim/seo/sitemap` | `{ loc, lastmod, hrefLangs, images }`. An empty list or text is left out of the sitemap |
| `buildHrefLangs(locales, current, urlFn, options)` | `buildHrefLangs(locales, urlFn, options)` |
