---
"@openprim/db": minor
---

`cursorAfter`, `readCursor`, `exactTime` and `olderThan` from `@openprim/db` make a list with a next page for Postgres. Every row comes once, also when many were made at the same moment, and an index finds each page. A text that is no cursor gives null.
