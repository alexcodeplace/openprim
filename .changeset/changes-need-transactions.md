---
"@openprim/comments": minor
"@openprim/content": minor
"@openprim/fields": minor
"@openprim/forms": minor
"@openprim/i18n-content": minor
"@openprim/menus": minor
"@openprim/db": minor
---

A change that takes more than one statement is saved as a whole: in a transaction on Postgres, in one batch on D1. A Postgres client that has no transactions is refused with a clear error, before anything is written.

| Before | After |
|---|---|
| `drizzle(neon(url), { schema })` from `drizzle-orm/neon-http`, for changes in `@openprim/comments` and `@openprim/menus` | `neon(url, schema)` from `@openprim/db/neon` |
| the same for changes in `@openprim/content` and `@openprim/fields`, for `deleteSubmission` with `onChange`, and for the default language in `@openprim/i18n-content` | the same |

The versions and autosaves of an entry, and previews and backups of field definitions, need such a client for reading too. All other reading works without transactions.

`importContent` with `mode: 'merge'` still saves entry by entry, so that a long import does not hold up others. When it stops halfway, run it again.

Any other Drizzle client works as it is, or through `fromDrizzle(client)` from `@openprim/db`. Update these packages and `@openprim/db` together.
