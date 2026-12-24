---
"@openprim/fields": minor
"@openprim/fields-react": minor
"@openprim/content": minor
---

A field with `readOnly` has one rule everywhere: only somebody with the right `fields.editReadOnly`, or `system`, changes it. `setBlockDocument`, `saveBlocks`, `restoreFieldsRevision`, `handleFields`, and `saveEntry` and `restoreEntryVersion` of `@openprim/content/fields` follow it as `setValues` does, and throw `FieldValidationError` with the place in `field`.

- The definition of today says which fields are read-only, also for a block that was saved with an older one.
- A new block or row can leave a read-only field empty, or give it the `defaultValue` of the field. `BlockDocumentEditor` starts a new block with these values.
- Going back to a version keeps today's value where the version had none, and is refused where it had another one.

A page can have an old and a new version of the same block or field group. Each block is checked with its own version, and `BlockDocumentEditor` always offers the newest one. `definitionVersions` of a block document names the newest version that it has.

What is too large for D1 throws `too-large` (`FIELDS_TOO_BIG`, 413) in backups and changes of definitions, too.

**What you have to do:** give `fields.editReadOnly` to people who fill in read-only fields of blocks.
