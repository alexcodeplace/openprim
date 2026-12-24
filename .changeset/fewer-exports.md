---
"@openprim/menus": minor
"@openprim/comments": minor
"@openprim/i18n-content": minor
"@openprim/i18n-translator": minor
"@openprim/seo": minor
---

These packages export only what an app calls. What the packages use inside is no longer among it.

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
