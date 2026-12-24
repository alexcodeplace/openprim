---
"@openprim/fields": minor
---

Only somebody with the capability `fields.editReadOnly`, or a principal with `system: true`, changes a field that has `readOnly: true`. `setOptionsValues`, `setBlockDocument`, `restoreFieldsRevision`, and their D1 versions throw `FieldValidationError` for everybody else, with the place in `field`.

- Leaving a read-only field out of `setOptionsValues` or of a block removes its value, so that is refused as well. Send back the value that you read.
- A new block or row can leave a read-only field empty, or give it the `defaultValue` of the field.
- Going back to an older version is refused when a read-only field had another value then.
- The current definition of a field group says which fields are read-only, also for a block that was saved with an older one.

**What you have to do:** give `fields.editReadOnly` to the people who fill in read-only fields or go back to older versions of them, and `system: true` to your own jobs that do.
