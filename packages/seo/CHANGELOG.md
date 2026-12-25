# @openprim/seo

## 0.4.1

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.

## 0.4.0

### Minor Changes

- 5f82b27: These packages export only what an app calls. What the packages use inside is no longer among it.
  
  | Before | After |
  |---|---|
  | `assertCanManageMenus`, `MAX_ITEMS_PER_MENU`, `MAX_MENU_DEPTH`, `MENU_KEY_RE` from `@openprim/menus` | gone. Every call checks the right and the limits itself, and says so with an error |
  | `isMenuConflictError(error)` | `error.name === 'MenuConflictError'`, or `error.publicError.code === 'MENU_CHANGED'` |
  | `normalizeCommentInput`, `assertCanModify`, `assertCanModerate`, `encodeCursor`, `decodeCursor`, `clampLimit` and the types `Keyset`, `ClampLimitOptions` from `@openprim/comments` | gone. Pass the `nextCursor` of a list back as you got it |
  | `MAX_BODY_LEN` from `@openprim/comments` | gone. A comment can have 10,000 characters |
  | `CLASSIFY_TIMEOUT_MS` from `@openprim/comments/moderation` | gone. A moderator has 10 seconds |
  | `CommentNotFoundError`, `CommentSanitizationError`, `CommentModerationConflictError` and the other error classes, and `isCommentError`, from `@openprim/comments/moderation` and `@openprim/comments/moderation/decision` | from `@openprim/comments`, which has `CommentModerationError` now too |
  | `STATUS_VALUES`, `assertFieldKey`, `assertEntityType`, `assertEntityId` from `@openprim/i18n-content` | gone |
  | `pushSchema`, `i18nContentMigrationSql`, `i18nContentD1Sql` from `@openprim/i18n-content/migrate` | from `@openprim/i18n-content` |
  | `isI18nTranslatorError`, `isUnknownLocaleError`, `isSourceUnavailableError`, `isNoAdaptersConfiguredError` from `@openprim/i18n-translator` | look at `error.code`: `UNKNOWN_LOCALE`, `SOURCE_UNAVAILABLE`, `NO_ADAPTERS_CONFIGURED` |
  | `LOCALE_BCP47` from `@openprim/seo/hreflang`, `MAX_IMAGES_PER_URL` from `@openprim/seo/sitemap` | gone. `buildHrefLangs` and `renderUrlSet` use them inside |
- fefda07: Two calls take only what they use, and a sitemap takes only whole web addresses.
  
  | Before | After |
  |---|---|
  | `buildUrlEntry(loc, { lastmod, hrefLangs, images })` from `@openprim/seo/sitemap` | `{ loc, lastmod, hrefLangs, images }`. An empty list or text is left out of the sitemap |
  | `renderUrlSet` and `renderSitemapIndex` write every `loc` and `href` as it is, such as `/about` | they throw a `RangeError` unless it starts with `https://` or `http://` |
  | `buildHrefLangs(locales, current, urlFn, options)` | `buildHrefLangs(locales, urlFn, options)` |

## 0.3.0

### Minor Changes

- 02e5e44: `renderHead` from `@openprim/seo/head` writes the head of a page in one call: title, description, canonical address, links to its other languages, and what a shared link shows. Texts are escaped.

## 0.2.3

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.

## 0.2.2

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.

## 0.2.1

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.

## 0.2.0

### Minor Changes

- a5751e8: `buildHrefLangs` now declares the same `x-default` for every locale of a page, as Google expects. **Behaviour change:** `x-default` used to point at the `current` locale's URL; it now points at `locales[0]`, or at the locale passed as the new optional fourth argument `{ xDefault }`. The `current` argument no longer affects the result and is kept only for compatibility.
- 30abce6: `buildRobotsTxt` accepts `groups`, per-agent groups (`{ userAgents, allow, disallow }`) written after the `User-agent: *` group, each after a blank line, and `comments`, lines written first as `# text`. A host can now give crawlers such as AI search or training bots their own rules. Line breaks, invalid crawler identifiers or rule paths, empty groups, and attempts to configure the wildcard group through `groups` throw `RangeError`. Without the new options the output is unchanged, except that a line break in `sitemapUrl` or `disallowPaths` now throws `RangeError` instead of being written into the file.
- f3c6eb6: Sitemap URL entries accept `images` (`{ loc }[]`, also through `buildUrlEntry(loc, { images })`). `renderUrlSet` writes each as `<image:image><image:loc>…</image:loc></image:image>` after the entry's `xhtml:link` alternates and declares the image sitemap namespace (`xmlns:image`) when any entry has images. Image locations containing characters forbidden in XML and entries exceeding 1000 images (`MAX_IMAGES_PER_URL`) throw `RangeError`. Output without images is unchanged.

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.0.1

#### Patch Changes

- d72b1ba: Initial publish — first versioned release.
