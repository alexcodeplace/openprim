---
"@openprim/fields": minor
---

`previewFieldsBackupRestore` and `restoreFieldsBackup` ask for the same rights on Postgres and on D1, before anything is written:

- `manageDefinitions` on the group, block or options page in the backup, named by its key, and the right to migrate.
- `write` on every record in the backup. For an options page, that is `{ entityType: 'options', entityId: key }`.
- For an options page also its `manageCapability`, both of the page as it is now and of the one in the backup.

A group, block or page that your code owns is not replaced by a backup. On Postgres, `codeGroups`, `codeBlocks` and `codePages` in the options count here, too, so a page can come back below a page from your code.

**What you have to do:** let `authorization.assert` allow `manageDefinitions` for `fields-group-definition`, `fields-block-definition` and `fields-options-definition` to people who restore backups.
