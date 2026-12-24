---
"@openprim/content": minor
---

There is one `exportContent`, in `@openprim/content/migrate`, for Postgres and D1. Its file has the entries with their terms, and now also the types and statuses, and the versions when you ask for them. `importContent` takes this file and every earlier archive. `parseContentImport` takes it too, and the files of the `exportContent` that was in `@openprim/content`.

| Before | After |
| --- | --- |
| `exportContent(tx, actor, { typeKeys, includeRevisions, limits }, { audit })` from `@openprim/content` | `exportContent(db, actor, { types, revisions })` from `@openprim/content/migrate` |
| `exportContentD1(db, actor, { typeKeys, includeRevisions, limits })` | the same `exportContent(db, actor, { types, revisions })` |
| `overrideCanExport: { reason, operationId }` and `audit`, for a type with `canExport: false` | the right `manageType` of that type. Write down who exported in your own route |
| the right `read` of the types and entries | the right `content.export` |
| `exportContent(db, actor)` from `@openprim/content/migrate`, with the right `content.export` | also `readProtected` of each type that has entries with a password. When it is missing, it throws and names the types. `system` can do everything |
| `exportContent(db, actor, { includeSettings: true })`, which gave `settings: {}` | leave it out, and take your settings from `@openprim/content/settings` |
| `ContentExportError` | `ContentMigrateError`, which now has a `code` (`invalid`, `forbidden` or `changed`) and a `publicError` |
| `bundle.generatedAt`, `bundle.taxonomies` and `termIds` of an entry in the file | `exportedAt`, `terms` and the `terms` of an entry. `parseContentImport` still gives a bundle |

`types` with a name that does not exist, or with nothing in it, is an error. Fields and blocks are not in the file: take them with `exportFields` of `@openprim/fields`, or `exportFieldsD1` on D1.

Gone without a replacement: the types `ContentExportSelection`, `ContentExportSnapshotReader`, `ContentExportOverride`, `ContentExportAudit` and `ContentExportErrorCode`, and the answers `CONTENT_EXPORT_INVALID` and `CONTENT_EXPORT_TOO_BIG`.
