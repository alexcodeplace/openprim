---
"@openprim/fields": minor
---

Blocks, options pages and versions of a record have the shape of all other calls: the database, the person, what to do, and your options. They work the same on Postgres and on D1, start a transaction or a batch themselves, and tell `onChange`, whose queries are saved together with the change. Inside a transaction of yours, pass that transaction as `db`.

In the table, `ref` is `{ type, id }` where it was `{ entityType, entityId }`, and `options` is `{ authorization, onChange, sanitizer, … }`: what was in the `FieldsContext`, without the person.

| Before | After |
|---|---|
| `getBlockDocument(db, ref, context)` | `getBlockDocument(db, actor, { ref }, options)` |
| `setBlockDocument(tx, ref, document, { expectedVersion, operationId, expectedTransactionIdentity, parentRevisionId }, registry, context)` | `setBlockDocument(db, actor, { ref, document, registry, expectedVersion, operationId, parentRevisionId }, options)` |
| `deleteBlockDocument(tx, ref, { expectedVersion, operationId, expectedTransactionIdentity, parentRevisionId }, context)` | `deleteBlockDocument(db, actor, { ref, expectedVersion, operationId, parentRevisionId }, options)` |
| `getOptionsValues(db, key, context)` | `getOptionsValues(db, actor, { key }, options)`. A field or group without a value is not there, where it was `null` or `{}` |
| `setOptionsValues(tx, key, values, { expectedVersion, operationId }, context)`, which removed the fields that were left out | `setOptionsValues(db, actor, { key, values, expectedVersion, operationId }, options)`, which keeps them. `null` removes a field |
| `captureFieldsRevision(tx, ref, { expectedVersion, operationId, expectedTransactionIdentity, parentRevisionId }, context)` | `captureFieldsRevision(db, actor, { ref, expectedVersion, operationId, parentRevisionId }, options)` |
| `restoreFieldsRevision(tx, ref, revisionId, { expectedVersion, operationId, expectedTransactionIdentity, parentRevisionId }, context)` | `restoreFieldsRevision(db, actor, { ref, revisionId, expectedVersion, operationId, parentRevisionId }, options)` |
| `getFieldsRevision(db, ref, revisionId, context)` | `getFieldsRevision(db, actor, { ref, revisionId }, options)` |
| `listFieldsRevisions(db, ref, { limit, cursor, kind }, context)` | `listFieldsRevisions(db, actor, { ref, limit, cursor, kind }, options)` |
| `nextCursor` and `cursor` of that list are `{ createdAt, id }`, type `FieldsRevisionCursor` | a text, or `null` at the end. Pass it back as you got it |
| `diffFieldsRevisions(db, ref, leftRevisionId, rightRevisionId, context)` | `diffFieldsRevisions(db, actor, { ref, leftRevisionId, rightRevisionId }, options)` |
| type `FieldsMutationOptions` | `OptionsValuesCommand` |
| types `BlockDocumentMutationOptions`, `FieldsRevisionMutation` for these calls | `BlockDocumentCommand`, `FieldsRevisionCommand` |

`expectedTransactionIdentity` is gone. To save something else in the same go, put the calls in `together` of `@openprim/db/one-write`.

The `expectedVersion` of an options page that somebody opened before the update no longer fits, so they have to load the page again.
