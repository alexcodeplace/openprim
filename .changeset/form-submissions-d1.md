---
"@openprim/forms": minor
---

Form submissions work on D1. Create the table with the statements of `formsD1Sql()` and pass the D1 client to `createDbSubmissionStore`.

`min` and `max` count characters on email, url and tel fields too, as they do on text fields.

**What you have to do:** if an email, url or tel field of yours has `min` or `max`, check that the number fits. It had no effect on these fields before.
