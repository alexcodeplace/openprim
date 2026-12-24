---
"@openprim/content": minor
---

The calls that create and change content types and statuses work the same on Postgres and on D1. Each one saves everything itself, in a transaction or in one D1 batch, and starts again when something changed in between. Inside a transaction of yours, pass that transaction.

`onChange` hears of every change. The queries it returns are saved together with the change, or not at all.

| Before | After |
|---|---|
| `createContentType(tx, actor, input, authorization, effects, { codeTypes })` and `prepareCreateContentTypeD1(db, actor, input, deps, { codeTypes })` with `db.batch` | `createContentType(db, actor, input, { authorization, onChange, codeTypes })` |
| `createContentStatus(tx, …)`, `prepareCreateContentStatusD1` | `createContentStatus(db, actor, input, { authorization, onChange, codeStatuses })` |
| `previewContentTypeChange(tx, actor, input, authorization, opts)`, `preparePreviewContentTypeChangeD1` | `previewContentTypeChange(db, actor, input, { authorization, ...opts })` |
| `applyContentTypeChange(tx, actor, input, authorization, effects, opts)`, `prepareApplyContentTypeChangeD1` | `applyContentTypeChange(db, actor, input, { authorization, onChange, ...opts })` |
| `previewContentStatusChange`, `applyContentStatusChange`, `preparePreviewContentStatusChangeD1`, `prepareApplyContentStatusChangeD1` | `previewContentStatusChange(db, actor, input, { authorization })`, `applyContentStatusChange(db, actor, input, { authorization, onChange })` |
| `readContentCodeRegistryVersion(tx, actor, authorization)`, `prepareReadContentCodeRegistryVersionD1` | `readContentCodeRegistryVersion(db, actor, { authorization })` |
| `previewContentCodeReconciliation(tx, actor, input, authorization, { reassignment })`, `preparePreviewContentCodeReconciliationD1` | `previewContentCodeReconciliation(db, actor, input, { authorization, reassignment })` |
| `applyContentCodeReconciliation(tx, actor, input, authorization, effects, destructive, { reassignment })`, `prepareApplyContentCodeReconciliationD1` | `applyContentCodeReconciliation(db, actor, input, { authorization, onChange, destructive, reassignment })` |
| `contentBackupDestinationHash(tx, payload)`, `preparePreviewContentBackupRestoreD1` | `previewContentBackupRestore(db, actor, manifest, { authorization, destructive })`, which gives `{ manifest, destinationCorpusHash }` |
| `restoreContentBackup(tx, actor, input, authorization, effects, { backups })`, `prepareRestoreContentBackupD1` | `restoreContentBackup(db, actor, input, { authorization, onChange, destructive: { backups } })` |
| `effects: { audit: { record(tx, event) }, outbox: { enqueue(tx, event) } }` | `onChange: (event) => [sql\`…\`]`, also as the argument of `publishContentImport`, `rollbackContentImport` and `reversePublishedContentImport` where `effects` was |
| `authorize(db, actor, key)` for D1, which gives `{ policyVersion, items }` | `authorization.assert(db, actor, action, key)`, which gives `{ policyVersion }`. What it reads with this `db` is checked again by itself |
| `prepareAudit(db, event)`, `prepareOutbox(db, event)` | `onChange` |
| `event.principalId` of a change or an import | `event.userId` |
| types `ContentDefinitionEffects`, `ContentDefinitionAudit`, `ContentDefinitionOutbox`, `ContentImportLifecycleEffects` | `OnDefinitionChange`, `OnContentImportChange` |
| types `ContentDefinitionD1CreationDependencies`, `ContentTypeD1Dependencies`, `ContentStatusD1Dependencies`, `ContentBackupRestoreD1Dependencies`, `ContentCodeReconciliationD1Dependencies` | `DefinitionChangeOptions` |

`previewContentCodeReconciliation` and `applyContentCodeReconciliation` ask your `authorization` for each type that changes, with its key, on both databases.

`resolveContentTypes` and `resolveContentStatuses` leave out what an unfinished import brought in.
