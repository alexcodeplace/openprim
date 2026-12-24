---
"@openprim/content": minor
"@openprim/fields": minor
---

`@openprim/content/fields` loads, saves and restores an entry together with its fields and blocks, on Postgres and D1. All of it is saved, or nothing, and it is kept as one version. `@openprim/content` now depends on `@openprim/fields`.

The calls that prepared a part of a D1 batch are gone. Use these, or put several calls in `together` of `@openprim/db/one-write`: it saves all of them or nothing, on both databases.

| Before | After |
| --- | --- |
| `prepareCreateContentEntryD1` and `prepareSetBlockDocumentD1` in one batch | `saveEntry(db, actor, null, { type, slug, title, body, fields, blocks }, { sanitize })` from `@openprim/content/fields` |
| `prepareContentCommandD1` or `prepareContentRevisionD1`, with `prepareCaptureFieldsRevisionD1` and `prepareSetBlockDocumentD1` | `saveEntry(db, actor, id, { title, fields, blocks }, { version, sanitize })` |
| `prepareRestoreContentRevisionD1` with `prepareRestoreFieldsRevisionD1` | `restoreEntryVersion(db, actor, id, revisionId, { version, sanitize })` |
| `prepareCreateContentEntryD1(db, input, actor, deps)` alone | `createEntry(db, actor, input, options)` |
| `prepareContentCommandD1(db, id, { patch, transition }, actor, deps)` alone | `updateEntry`, `publish`, `unpublish`, `schedule`, `setStatus`, `trash` and `restore`, several of them in `together` |
| `prepareContentRevisionD1(db, { entry, type, status }, actor)` alone, before a change of your own | leave it out: `updateEntry` and `saveEntry` keep what was there as a version, and `updateEntry` takes your `revisionId` for it |
| `prepareRestoreContentRevisionD1(db, id, revisionId, input, actor, deps)` alone | `restoreRevision(db, actor, id, revisionId, options)` |
| `preparePermanentContentDeleteD1` and `prepareApplyPermanentContentDeleteD1` | `remove(db, actor, id)` |
| `prepareSetBlockDocumentD1(db, ref, document, mutation, registry, context)` | `setBlockDocument(db, actor, { ref, document, registry, expectedVersion, operationId, parentRevisionId }, options)`, or `saveBlocks`, which also checks the document |
| `prepareCaptureFieldsRevisionD1(db, ref, mutation, context)` | `captureFieldsRevision(db, actor, { ref, expectedVersion, operationId, parentRevisionId }, options)` |
| `prepareRestoreFieldsRevisionD1(db, ref, revisionId, mutation, context)` | `restoreFieldsRevision(db, actor, { ref, revisionId, expectedVersion, operationId, parentRevisionId }, options)` |
| `prepareEffects`, `prepareEvidence` and `outbox`, for queries of your own | `onChange`, which returns queries that are saved together with the change |

- Gone from `@openprim/content` with them, without a replacement: the types `ContentD1CreateDependencies`, `ContentD1CreateResult`, `ContentD1CommandInput`, `ContentD1CommandResult`, `ContentD1CommandDependencies`, `ContentD1RevisionInput`, `ContentD1RevisionContributionResult`, `ContentD1PermanentDeleteDependencies`, `ContentPermanentDeleteResult`, `ContentPermanentDeleteItem`, `ContentPermanentDeletePlan`, `ContentCreateEntryInput`, `ContentAuthorAuthority`, `ContentMutationContext`, `ContentHooks`, `ContentOutbox`, `ContentWriteDependencies`, `ContentTransitionRule` and `ContentEntryTransitionInput`.
- Gone from `@openprim/fields`: the types `D1BlockDocumentMutationOptions`, `D1FieldsRestoreMutation` and `D1FieldsRestoreResult`.
- New in `@openprim/fields`: `saveBlocks`, `recordOptions`, and `parentRevisionId` for `listFieldsRevisions`, which finds the fields that belong to one version of yours.
- New in `@openprim/content`: `updateEntry` and `restoreRevision` take a `revisionId` of yours for the version that they keep.

Somebody who may change an entry with a password, but has no `readProtected`, gets it with empty body, fields and blocks, and `textHidden: true`. They can fill in a text, a field or blocks that are empty. A change of one that has something in it already is refused with `code: 'text-hidden'` (`CONTENT_TEXT_HIDDEN`, 422), also a list with rows, and also the `body` in `updateEntry`. Send only what they filled in.

On D1, `saveEntry` keeps the fields and blocks as one version, which can have about 1.9 MB. For an entry with more, it refuses. Shorten a field with `setValues` first, which keeps no version.
