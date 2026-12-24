---
"@openprim/fields": patch
---

On D1, the blocks of a record can take up to 1.95 MB when your `blockPolicy` allows it, and a page of that size can be changed and made shorter. It was 1 MB.

A backup of a field group takes `codeBlocks` into account: `exportFieldsBackup`, `applyFieldGroupChange` and `restoreFieldsBackup` work with records that have a block from your code.
