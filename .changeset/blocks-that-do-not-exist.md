---
"@openprim/fields": minor
---

A block document that names a block, or a version of a block or field group, that does not exist is wrong input. `handleFields` answers 422 with `FIELDS_INVALID`.

| Before | After |
| --- | --- |
| `validateBlockDocument` throws `FieldsLifecycleError` with `code: 'integrity'`, or `FieldDefinitionIntegrityError` for a field group | `FieldsLifecycleError` with `code: 'validation'` and the place in `field`. Inside a reusable block, which is stored already, nothing changes |
