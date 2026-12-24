---
"@openprim/fields": minor
"@openprim/fields-react": minor
"@openprim/content": minor
---

Going back to a version works for everybody who may change the record, also when it has read-only fields. Without the right `fields.editReadOnly`, `restoreFieldsRevision` keeps today's value of every read-only field instead of throwing `is read-only`. That includes the blocks and rows that are still there. In a block or row that was gone, the field gets its `defaultValue`, or nothing. With the right, everything comes back as it was.

- The answer has `kept`, the names of the read-only fields that differ from the version, for example `['sale.price']`, so your page can say so. `restoreRevision` of `httpFields` gives it too, and so does `restoreEntryVersion` of `@openprim/content/fields` when there are any.
- `setOptionsValues` keeps the fields that you leave out, so a read-only field can be left out there. In a block, send back the value that you read.
- `setValues`, `saveBlocks`, `handleFields` and `saveEntry` have the same rule for read-only fields as `setBlockDocument` and `setOptionsValues`.
- `BlockDocumentEditor` starts a new block with the `defaultValue` of its fields, also of the read-only ones.

A page can have an old and a new version of the same block or field group. Each block is checked with its own version, and `BlockDocumentEditor` always offers the newest one. `definitionVersions` of a block document names the newest version that it has.

What is too large for D1 throws `too-large` (`FIELDS_TOO_BIG`, 413) in backups and changes of definitions, too.

**What you have to do:** show `kept` where people go back to a version. Your own code passes `system` from `@openprim/util/actor` as the actor to change read-only fields.
