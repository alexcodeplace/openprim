---
"@openprim/fields": patch
---

On D1, the blocks of a record can take up to 1.95 MB when your `blockPolicy` allows it. It was 1 MB. `saveBlocks` can change and shorten a page of that size. `saveEntry` first keeps what was there as a version, so there the fields and blocks of an entry have to fit into 1.95 MB together.

A backup of a field group or a block takes `codeBlocks` into account: `exportFieldsBackup`, `applyFieldGroupChange`, `applyFieldBlockChange` and `restoreFieldsBackup` work with records that have a block from your code.
