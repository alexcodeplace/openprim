---
"@openprim/content": patch
---

- When two entries or terms of a file would replace the same one, `previewImport` and `startImport` name both. That is so when one has its id and the other one its slug.
- Publishing and undoing an import look at `readProtected` again when an entry that it replaces has a password.
- `exportContent` with `fields` says what to do when there are more than 10,000 entries. The error is a `ContentMigrateError` with the code `too-large`.
