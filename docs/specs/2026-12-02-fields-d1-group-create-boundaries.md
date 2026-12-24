# Native D1 field group creation

Apps call `createFieldGroup` of `@openprim/fields`. On D1 the call runs the batch itself, and the host adds queries of its own through `onChange` instead of preparing guards.

Fields owns normalization, code-key collisions, definition versions and creation receipts. Share validation, normalization, request identity and SQL statements with the callback command. The D1 builder accepts only an executor and preparer, authenticates the Fields context before reading any definition or receipt, and returns a native contribution. The host owns the batch.

Database field group creation commits the current row, immutable revision 1 and the scoped operation receipt together. The host supplies prepared statements that check current actor authority and any persisted code-key authority in the same batch. The package guards operation ID and key absence. It rejects invalid or oversized definitions and unbounded authority contributions before effects.

An exact retry rechecks current authority, the creation receipt, and the observed current definition and immutable revision before returning the resolved group. This preserves the callback command's response if a subsequent definition operation changed the current revision. Changed scope or normalized input conflicts. D1 uses its native preparation contracts. PostgreSQL retains its opaque transaction path.
