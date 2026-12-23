---
"@openprim/comments": minor
"@openprim/i18n-content": minor
---

Delete what hangs on a record that you delete: `removeTarget(db, target, moderator)` deletes its comments, and `removeTranslations(db, { entityType, entityId })` its translations. On PostgreSQL, call them in the same transaction.

`list` and `listForModeration` of comments also give the `total` when you ask `withTotal: true`.
