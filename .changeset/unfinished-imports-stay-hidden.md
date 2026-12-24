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

Publishing or reversing an import looks once more whether entries of other content types have a status that the import changes, and then changes nothing and says so. For such a status, the plan asks for the rights on every type whose entries can have it, also a type without `statusKeys`. Reversing an import on D1 puts back everything that it replaced: content types, statuses, entries with their pictures, and versions.

`publicError` from `@openprim/util` knows more errors: changes of content types and field groups that are wrong or out of date, imports and exports that are refused, wrong settings, and an unknown language or field in `@openprim/i18n-content`.
