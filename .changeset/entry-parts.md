---
"@openprim/content": minor
"@openprim/fields": minor
---

`@openprim/content` no longer installs `@openprim/fields`. You pass in what loads and saves the fields and blocks of your entries, so an app without fields doesn't get that package, and an app that keeps such values in its own tables can use `@openprim/content/fields`, too.

If your entries have fields, install `@openprim/fields` yourself and change these calls:

```ts
// before
await loadEntry(db, actor, id)
await saveEntry(db, actor, id, input, { version, sanitize, mayLink, codeBlocks })
await exportContent(db, actor, { fields: { authorization, codeBlocks } })
await startImport(db, actor, file, { sanitize, fields: { authorization, codeBlocks, remap } })

// after
import { recordFields } from '@openprim/fields'
import { recordFieldsTransfer } from '@openprim/fields/migrate'

const fields = recordFields({ sanitize, mayLink, codeBlocks })
await loadEntry(db, actor, id, { fields })
await saveEntry(db, actor, id, input, { version, sanitize, fields })

const moving = recordFieldsTransfer({ authorization, sanitize, codeBlocks, remap })
await exportContent(db, actor, { fields: moving })
await startImport(db, actor, file, { sanitize, fields: moving })
```

- Move `mayLink`, `media`, `fieldTypes`, `cloneResolver`, `codeBlocks` and `blockPolicy` to `recordFields`, and give it `sanitize` as well. One that stays behind in the options of a call would do nothing there, so it is a `TypeError` that names it.
- `restoreEntryVersion` needs `fields` as well. Without it, these calls throw a `TypeError`.
- `recordType` is an option of the call, also for export and import: `{ fields: moving, recordType: 'page' }`. `recordFieldsTransfer` refuses it with a `TypeError`.
- `ContentArchive` has the type of the file with the fields as a parameter: `ContentArchive<FieldsExportManifest>`. `ExportFieldsOptions` and `ImportFieldsOptions` are gone.
- An import refuses a file with fields of a record of another type at once, with the `ContentImportError` for fields that don't belong to its entries.
- On Postgres, the `operationId` of going back to one version is refused for another version, also when both have the same text. D1 did that already.
- Of two calls of `saveEntry` for a new entry with the same `operationId` at the same moment, the second one waits on Postgres and then changes nothing.
- Publishing an import works when it replaces an entry or a term with another date of creation than in the file, for example one that is here under another id. It was refused before. The date that is here stays.
