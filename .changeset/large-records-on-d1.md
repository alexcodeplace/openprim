---
"@openprim/fields": patch
---

On D1, a record with more than 1 MB of values can be changed and shortened. One version of a record, with its values and blocks, can have about 1.9 MB there. `captureFieldsRevision` refuses a larger one with `code: 'validation'`.
