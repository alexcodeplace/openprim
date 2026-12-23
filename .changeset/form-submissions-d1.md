---
"@openprim/forms": minor
---

Form submissions work on D1: pass the D1 client to `createDbSubmissionStore`. `pushSchema(db)` creates the table, on Postgres and on D1, and `formsD1Sql()` gives the statements for a D1 migration file.

`min` and `max` count characters on email, url and tel fields too, as they do on text fields.

**What you have to do:** if an email, url or tel field of yours has `min` or `max`, check that the number fits. It had no effect on these fields before.
