---
"@openprim/fields": minor
"@openprim/fields-react": minor
"@openprim/content": minor
---

**A change of behaviour:** a save that changes a read-only field is refused until the person has the right `fields.editReadOnly`. This goes for values (`setValues`), blocks (`setBlockDocument`, `saveBlocks`) and options pages (`setOptionsValues`), and for `handleFields` and `saveEntry` of `@openprim/content/fields`. They throw `FieldValidationError` (`FIELD_VALIDATION`, 422) with the place in `field` and `is read-only` in `detail`. A save that leaves the field out of `setValues`, or sends the same value, goes through.

Your app's own code passes `system` from `@openprim/util/actor` as the actor, and may change every field.

- The definition of today says which fields are read-only, also for a block that was saved with an older one.
- A new block or row can leave a read-only field empty, or give it the `defaultValue` of the field. `BlockDocumentEditor` starts a new block with these values.
- Going back to a version (`restoreFieldsRevision`, `restoreEntryVersion`, `restoreRevision` of `httpFields`) keeps today's value of every read-only field, also in blocks and rows that are still there. In a block or row that was gone, the field gets its default, or nothing. `kept` in the answer names these fields, so your page can say so. With the right, everything comes back as it was.

A page can have an old and a new version of the same block or field group. Each block is checked with its own version, and `BlockDocumentEditor` always offers the newest one. `definitionVersions` of a block document names the newest version that it has.

What is too large for D1 throws `too-large` (`FIELDS_TOO_BIG`, 413) in backups and changes of definitions, too.

**What you have to do:** give `fields.editReadOnly` to people who fill in read-only fields, and pass `system` where your own code does.
