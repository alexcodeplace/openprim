---
"@openprim/i18n-content": minor
---

Languages and translations work on D1. `pushSchema(db)` creates the tables there too, and `i18nContentD1Sql()` gives the statements for a migration file.

`markStale` marks all fields in one statement, and none when one of the field keys is invalid.

Times come from the clock of your app on both databases, so the times of one record can be compared.
