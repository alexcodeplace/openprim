---
"@openprim/i18n-content": minor
---

Show a record in the visitor's language, and the original where a translation is not ready:

```ts
const locale = await visitorLocale(db, request)
const { values, original } = await inLocale(db, { entityType: 'post', entityId: post.id }, locale, { title: post.title, body: post.body })
// original: {} when everything is translated, or for example { body: 'missing' } or { title: 'outdated' }
```

`listInLocale` does it for a list in one read. After an original text changed, call `sourceChanged` with the new texts: it marks the translations made from another text as outdated. `hashSource` is here too, for the `sourceHash` of a translation you save yourself.

A translation that was made from another text than the one you give `inLocale` counts as outdated, also when it was finished after the change. One that somebody wrote by hand always counts.

`getTranslations` and `getTranslationsFor` work as before, and still return outdated translations.
