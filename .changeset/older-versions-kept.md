---
"@openprim/fields": patch
"@openprim/content": patch
---

`restoreFieldsRevision` and `restoreEntryVersion` name every value of the version that did not come back. `kept` now also has the values whose field is gone or has another type since.

A read-only field that is required and was empty already does not stop `setValues` and `saveBlocks` for somebody without the right `fields.editReadOnly`. That happens when a block or row comes back from an older version and the field has no default. For the same reason `validateBlockDocument` and imports take a block or row without it. `setBlockDocument` and a change of a field group ask for it, except where it was empty already.
