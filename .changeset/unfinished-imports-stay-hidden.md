---
"@openprim/content": minor
"@openprim/fields": minor
"@openprim/i18n-content": minor
---

What an unfinished import brought in stays hidden by itself, in every call that reads content types, statuses, field groups, blocks and options pages.

| Before | After |
|---|---|
| `resolveFieldGroups(db, { publishedOnly: true })` | `resolveFieldGroups(db)` |
| `resolveFieldDefinitionVersion(db, key, revision, { publishedOnly: true })` | `resolveFieldDefinitionVersion(db, key, revision)` |
| your own condition on `host_session_id` | nothing |

`publicError` from `@openprim/util` knows more errors: changes of content types and field groups that are wrong or out of date, imports and exports that are refused, wrong settings, and an unknown language or field in `@openprim/i18n-content`.
