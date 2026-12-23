# @openprim/i18n-content

Translate your own records field by field, and see which translations are out of date.

More on the package page: [openprim.net/packages/i18n-content](https://openprim.net/packages/i18n-content)

```sh
npm install @openprim/i18n-content @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import { getTranslations, i18nContentSchema, markStale, pushSchema, setTranslation, upsertLanguage } from '@openprim/i18n-content'
import { createPgliteClient } from '@openprim/db/postgres/pglite'

const db = createPgliteClient({ schema: i18nContentSchema })
await pushSchema(db)
await upsertLanguage(db, { code: 'en', isActive: true, isDefault: true })
await upsertLanguage(db, { code: 'de', isActive: true })

const product = { entityType: 'product', entityId: 'product-1' }
await setTranslation(db, { ...product, fieldKey: 'title', locale: 'de', value: 'Eichentisch', sourceHash: 'hash-of-v1' })
await getTranslations(db, { ...product, locale: 'de' }) // { title: 'Eichentisch' }

// The original text changed, so translations made from the old one are out of date.
await markStale(db, { ...product, fieldHashes: { title: 'hash-of-v2' } })
```

The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`: a Postgres one, or `createD1Client` for Cloudflare D1. For D1 migration files, `i18nContentD1Sql()` gives the statements.

Hash each source text and call `markStale` when it changes. When someone fixes a translation by hand, save it with `manualOverride: true` and later automatic writes leave it alone. To translate with an AI model, add [`@openprim/i18n-translator`](https://www.npmjs.com/package/@openprim/i18n-translator).
