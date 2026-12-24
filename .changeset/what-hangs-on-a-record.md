---
"@openprim/comments": minor
"@openprim/i18n-content": minor
---

Delete what hangs on a record that you delete: `removeTarget(db, moderator, target)` deletes its comments, and `removeTranslations(db, { entityType, entityId })` its translations. On PostgreSQL, call them in the same transaction.

`list` of comments also gives the `total` when you ask `withTotal: true`.
