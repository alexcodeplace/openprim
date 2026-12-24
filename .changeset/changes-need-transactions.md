---
"@openprim/comments": minor
"@openprim/content": minor
"@openprim/fields": minor
"@openprim/forms": minor
"@openprim/i18n-content": minor
"@openprim/menus": minor
"@openprim/db": minor
---

A change that takes more than one statement is saved as a whole on every database: in a transaction on Postgres, in one batch on D1. A Postgres client that has no transactions is refused with a clear error, before anything is written. Reading works with it as before.

| Before | After |
|---|---|
| `drizzle(neon(url), { schema })` from `drizzle-orm/neon-http`, for changes of menus and comments | `neon(url, schema)` from `@openprim/db/neon` |
| the same for content and fields, and for the default language in `@openprim/i18n-content` | the same |

Any other Drizzle client works as it is, or through `fromDrizzle(client)` from `@openprim/db`. Update these packages and `@openprim/db` together.
