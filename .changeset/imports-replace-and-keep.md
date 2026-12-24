---
"@openprim/content": patch
"@openprim/fields": patch
---

Imports with fields:

- `onConflict: 'replace'` leaves an entry with the fields and blocks of the file, also when the file has none for it. For other records, name them in `replaceRecords` of `startFieldsImport`.
- `onConflict: 'keep'` no longer stops when a field group or a block is another one here. It stays the current one, and the values of the file come with their own version of it.
- When a shared block is missing here, the error names it, as `reusableBlock:<id>`.
- An export of more than 10,000 records with fields is refused with the code `too-large` and says how many there are.
- A field group or block that you create or change after an import gets the next free version number.
