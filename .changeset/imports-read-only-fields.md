---
"@openprim/content": patch
"@openprim/fields": patch
---

Imports with `onConflict: 'replace'`:

- When a read-only field of a record that is here already would change, the import needs `fields.editReadOnly`, as `setValues`, `saveBlocks` and `saveEntry` do. The preview names the record and the field with the kind `unauthorized`, and `startImport` and `startFieldsImport` refuse with the status 403. Publishing and undoing such an import need the right, too. New records and values that stay the same come as before.
- A record keeps its fields and blocks when `omissions` of the file says that they could not be exported.
- On D1, an import that replaced a field group or a block with a definition of more than 100 KB can be undone.
