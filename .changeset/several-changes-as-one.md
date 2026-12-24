---
"@openprim/db": minor
---

`together(db, async (db) => { … })` from `@openprim/db/one-write` saves everything that is called in it, or nothing. On Postgres it is a transaction. On D1, the changes of all calls go in one batch, each with its own checks. When one of them does not fit, nothing is saved, and the error says which write it was.
