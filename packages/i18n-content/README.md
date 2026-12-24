# @openprim/i18n-content

Keep the texts of your products, posts or other records in several languages, in your own database. `inLocale` gives the text to show, and says which translations are missing or out of date.

More on the package page: [openprim.net/packages/i18n-content](https://openprim.net/packages/i18n-content)

```sh
npm install @openprim/i18n-content @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import { hashSource, i18nContentSchema, inLocale, pushSchema, setTranslation, sourceChanged, upsertLanguage } from '@openprim/i18n-content'
import { pglite } from '@openprim/db/pglite'

const db = pglite(i18nContentSchema)
await pushSchema(db)
await upsertLanguage(db, { code: 'en', isActive: true, isDefault: true })
await upsertLanguage(db, { code: 'de', isActive: true })

const product = { entityType: 'product', entityId: 'product-1' }
await setTranslation(db, { ...product, fieldKey: 'title', locale: 'de', value: 'Eichentisch', sourceHash: await hashSource('Oak table') })

const { values, original } = await inLocale(db, product, 'de', { title: 'Oak table', description: 'Solid wood.' })
// values: { title: 'Eichentisch', description: 'Solid wood.' }
// original: { description: 'missing' }

// The original text changed, so the translation made from the old one is out of date.
await sourceChanged(db, product, { title: 'Oak dining table' })
```

`inLocale` gives the text to show for each field. Where a translation is missing or out of date it gives the original, and `original` says which fields those are and why, so your page can mark them or set their `lang`. `listInLocale` does the same for a whole list in one read, and `visitorLocale(db, request)` finds the visitor's language. A translation that was finished after the original changed counts as out of date too, so give `inLocale` the same texts whose hash you save. To read stored translations as they are, also outdated ones and those that could not be renewed, use `getTranslations`. For a list in your admin, `getEntityTranslationStatusFor` says which records are `complete`, `stale`, `partial`, `failed` or `missing`. When you delete a record, `removeTranslations(db, product)` deletes its translations. These functions do not know who asks, so check that before you call the ones that write.

[Database design for translations: products and posts in several languages](https://openprim.net/guides/translations-in-database-drizzle-postgres) has the tables, and a list of products in the visitor's language.

The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`: a Postgres one, or `d1` for Cloudflare D1. For D1 migration files, `i18nContentD1Sql()` gives the statements.

When someone fixes a translation by hand, save it with `manualOverride: true` and later automatic writes leave it alone. To translate with an AI model, add [`@openprim/i18n-translator`](https://www.npmjs.com/package/@openprim/i18n-translator).
