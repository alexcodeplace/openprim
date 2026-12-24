---
"@openprim/fields": minor
---

The calls that create and change field groups, blocks and options pages work the same on Postgres and on D1. Each one saves everything itself, in a transaction or in one D1 batch, and starts again when something changed in between. Inside a transaction of yours, pass that transaction.

`onChange` hears of every change, once, with `{ action, key, operationId, userId, at, after, detail }`. The queries it returns are saved together with the change, or not at all.

In the table, `options` is `{ authorization, onChange, backups, sanitizer, codeGroups, codeBlocks, codePages, … }`: what was in the `FieldsContext`, without the person, and what were extra arguments.

| Before | After |
|---|---|
| `createFieldGroup(tx, group, context, { operationId })`, `prepareCreateFieldGroupD1` with `db.batch` | `createFieldGroup(db, actor, { definition: group, operationId }, options)` |
| `previewFieldGroupChange(db, key, expectedVersion, patch, strategy, context)`, `previewFieldGroupChangeD1` | `previewFieldGroupChange(db, actor, { key, expectedVersion, patch, strategy }, options)` |
| `applyFieldGroupChange(tx, impactToken, strategy, operationId, context, destructive, { migrationEffects })`, `prepareApplyFieldGroupChangeD1` | `applyFieldGroupChange(db, actor, { key, impactToken, strategy, operationId }, options)` |
| `createFieldBlock(tx, block, context, { operationId })`, `prepareCreateFieldBlockD1` | `createFieldBlock(db, actor, { definition: block, operationId }, options)` |
| `previewFieldBlockChange(db, context, input)`, `previewFieldBlockChangeD1` | `previewFieldBlockChange(db, actor, input, options)` |
| `applyFieldBlockChange(tx, context, input, { destructive })`, `prepareApplyFieldBlockChangeD1` | `applyFieldBlockChange(db, actor, { key, ...input }, options)` |
| `createOptionsPage(tx, page, context, { operationId })`, `prepareCreateOptionsPageD1` | `createOptionsPage(db, actor, { definition: page, operationId }, options)` |
| `updateOptionsPage(tx, key, patch, expectedVersion, context, { operationId })`, `prepareUpdateOptionsPageD1` | `updateOptionsPage(db, actor, { key, patch, expectedVersion, operationId }, options)` |
| `previewOptionsPageDeactivation(db, key, expectedVersion, context)`, `previewOptionsPageDeactivationD1` | `previewOptionsPageDeactivation(db, actor, { key, expectedVersion }, options)` |
| `applyOptionsPageDeactivation(tx, impactToken, strategy, operationId, context, destructive)`, `prepareApplyOptionsPageDeactivationD1` | `applyOptionsPageDeactivation(db, actor, { key, impactToken, strategy, operationId }, options)` |
| `exportFieldGroupBackup(db, key, context)`, `exportFieldBlockBackup`, `exportOptionsPageBackup`, `exportFieldGroupBackupD1`, `exportFieldBlockBackupD1` | `exportFieldsBackup(db, actor, { kind: 'group', key }, options)`, with `kind` `'group'`, `'block'` or `'optionsPage'` |
| `fieldsBackupDestinationHash(db, payload)`, `previewFieldGroupBackupRestoreD1`, `previewFieldBlockBackupRestoreD1`, `previewOptionsPageBackupRestoreD1` | `previewFieldsBackupRestore(db, actor, { kind, key, manifest }, options)`, which gives `{ manifestId, destinationCorpusHash, restoredCounts }` |
| `restoreFieldsBackup(tx, manifest, destinationCorpusHash, operationId, context, effects, backups)`, `prepareRestoreFieldGroupBackupD1`, `prepareRestoreFieldBlockBackupD1`, `prepareRestoreOptionsPageBackupD1` | `restoreFieldsBackup(db, actor, { kind, key, manifest, destinationCorpusHash, operationId }, options)` |
| `destructive: { backups, effects: { audit: { record }, outbox: { enqueue } } }` | `backups` and `onChange` in the options. The event of before is `change.detail` |
| `migrationEffects: { audit, enqueue }`, and `prepareAudit`, `prepareOutbox` for D1 | `onChange` |
| `prepareAuthority` for D1 | gone, `authorization` decides on both databases |
| `prepareBackup`, `readBackup` for D1 | `backups: { verify, read }`, as on Postgres. On D1 the backup has to be in a table, and both have to read it with the `db` they get, because the same batch checks that it is still there. Otherwise the change is refused |
| `event.principalId` of a change or an import | `event.userId` |
| type `FieldsDefinitionEvent`, for every change of a definition | `FieldsDefinitionChange`. `FieldsDefinitionEvent` is now its `detail`: what happened to stored values |
| `effects: { audit, enqueue }` as the last argument of `startFieldsImport`, `resumeFieldsImport`, `publishFieldsImport`, `rollbackFieldsImport`, `reversePublishedFieldsImport` | `onChange: (event) => [sql\`…\`]` in the same place |
| types `FieldsDestructiveEffects`, `FieldsDestructiveDependencies`, `FieldsDestructiveEffectEvent`, `FieldsGroupMigrationEffects`, `FieldsImportEffects` | `FieldsDefinitionChangeOptions`, `FieldsDefinitionEvent`, `OnFieldsImportChange` |
| types `D1FieldGroupCreateInput`, `D1FieldGroupChangeDependencies`, `D1FieldGroupRetentionStrategy`, `D1FieldGroupChangeStrategy`, `D1FieldGroupBackupRestoreSource`, `D1FieldGroupBackupRestoreInput`, `D1FieldBlockCreateInput`, `D1FieldBlockChangeInput`, `D1FieldBlockBackupRestoreSource`, `D1FieldBlockBackupRestoreInput`, `D1FieldBlockDefinitionAuthority`, `D1OptionsPageMutationInput`, `D1OptionsPageDeactivationInput`, `D1OptionsPageBackupRestoreSource`, `D1OptionsPageBackupRestoreInput`, `D1OptionsPageBackupRestorePreview` | `FieldsDefinitionOptions`, `FieldsDefinitionChangeOptions`, `FieldGroupChangeStrategy` |
