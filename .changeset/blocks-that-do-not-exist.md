---
"@openprim/fields": minor
---

A block document that names a block, or a version of a block or field group, that does not exist is wrong input. `handleFields` answers 422 with `FIELDS_INVALID`.

| Before | After |
| --- | --- |
| `validateBlockDocument` throws `FieldsLifecycleError` with `code: 'integrity'`, or `FieldDefinitionIntegrityError` for a field group | `FieldsLifecycleError` with `code: 'validation'` and the place in `field`. Inside a reusable block, which is stored already, nothing changes |
| `setBlockDocument` takes an empty text in a required field of a block | `saveBlocks`, `saveEntry` and `handleFields` refuse it for a block that is new or changed in this save, as `setValues` does. The error has `code: 'validation'` and names the block and the field. A stored block that nobody touched can stay |
