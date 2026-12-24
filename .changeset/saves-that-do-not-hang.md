---
"@openprim/fields": minor
---

On Postgres, saving the values, blocks or a version of a record waits at most ten seconds for an import or a change of a definition. Then it throws a `FieldsLifecycleError` with the code `busy`, which visitors see as `FIELDS_BUSY` (503), and the same call can be tried again. A `lock_timeout` that your transaction has counts instead.

What is too large for one row of D1, such as a version of a very large record, throws with the code `too-large`: `FIELDS_TOO_BIG` (413).

On D1, undoing an import puts back all values with a few statements, so a larger import can be undone too.
