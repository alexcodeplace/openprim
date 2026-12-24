---
"@openprim/commerce-catalog": minor
---

`@openprim/commerce-catalog/i18n` needs only `@openprim/i18n-content`.

| Before | After |
| --- | --- |
| `@openprim/i18n-content` and `@openprim/i18n-translator` came with this package | only `@openprim/i18n-content`. Do you call the translator yourself? Then add it to your `package.json` |
| the type `EntityTranslationStatus` of `productVisibleInLocale(status)` from `@openprim/i18n-translator` | from `@openprim/i18n-content` |
