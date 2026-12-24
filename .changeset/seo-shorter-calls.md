---
"@openprim/seo": minor
---

Two calls take only what they use, and a sitemap takes only whole web addresses.

| Before | After |
|---|---|
| `buildUrlEntry(loc, { lastmod, hrefLangs, images })` from `@openprim/seo/sitemap` | `{ loc, lastmod, hrefLangs, images }`. An empty list or text is left out of the sitemap |
| `renderUrlSet` and `renderSitemapIndex` write every `loc` and `href` as it is, such as `/about` | they throw a `RangeError` unless it starts with `https://` or `http://` |
| `buildHrefLangs(locales, current, urlFn, options)` | `buildHrefLangs(locales, urlFn, options)` |
