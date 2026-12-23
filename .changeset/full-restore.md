---
"@openprim/content": minor
---

`importContent` from `@openprim/content/migrate` brings back everything an archive holds, also when the archive was saved as JSON: categories and tags with their parents, and every column of an entry. With `replace`, entries that stay keep their versions and their password, and when something in the archive cannot be restored, nothing is deleted.

- An archive says which entries have a password, never the password itself. An entry whose password is not known here comes back private, and `closed` in the report names it. Set a password and make it public again.
- When an archive adds or changes categories or tags, the actor needs `canManageTaxonomy`.
- Archives from earlier versions still work. They do not say which entries had a password or which parent a category has, so check those entries after you restore them.
