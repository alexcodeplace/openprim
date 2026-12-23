---
"@openprim/forms": minor
---

Form submissions work on D1. Create the table with the statements of `formsD1Sql()` and pass the D1 client to `createDbSubmissionStore`.

`min` and `max` count characters on email, url and tel fields too, as they do on text fields.

A file or an object in a field is an error with the code `type`, and so are spaces in a number field. A file input that nobody used counts as empty.

**What you have to do:**

- If an email, url or tel field of yours has `min` or `max`, check that the number fits. It had no effect on these fields before.
- If your form has a file input, leave it out of the `fields` of the form and handle the file yourself.
