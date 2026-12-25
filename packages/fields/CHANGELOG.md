# @openprim/fields

## 0.6.3

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/db@0.5.5
  - @openprim/util@0.8.2

## 0.6.2

### Patch Changes

- b75524c: The README links to a guide on openprim.net that shows the package in a small app.
- Updated dependencies [b75524c]
  - @openprim/db@0.5.4
  - @openprim/util@0.8.1

## 0.6.1

### Patch Changes

- Updated dependencies [82d904d]
  - @openprim/util@0.8.0
  - @openprim/db@0.5.3

## 0.6.0

### Minor Changes

- db1d09c: `@openprim/content` no longer installs `@openprim/fields`. You pass in what loads and saves the fields and blocks of your entries, so an app without fields doesn't get that package, and an app that keeps such values in its own tables can use `@openprim/content/fields`, too.
  
  If your entries have fields, install `@openprim/fields` yourself and change these calls:
  
  ```ts
  // before
  await loadEntry(db, actor, id)
  await saveEntry(db, actor, id, input, { version, sanitize, mayLink, codeBlocks })
  await exportContent(db, actor, { fields: { authorization, codeBlocks } })
  await startImport(db, actor, file, { sanitize, fields: { authorization, codeBlocks, remap } })
  
  // after
  import { recordFields } from '@openprim/fields'
  import { recordFieldsTransfer } from '@openprim/fields/migrate'
  
  const fields = recordFields({ sanitize, mayLink, codeBlocks })
  await loadEntry(db, actor, id, { fields })
  await saveEntry(db, actor, id, input, { version, sanitize, fields })
  
  const moving = recordFieldsTransfer({ authorization, sanitize, codeBlocks, remap })
  await exportContent(db, actor, { fields: moving })
  await startImport(db, actor, file, { sanitize, fields: moving })
  ```
  
  - Move `mayLink`, `media`, `fieldTypes`, `cloneResolver`, `codeBlocks` and `blockPolicy` to `recordFields`, and give it `sanitize` as well. One that stays behind in the options of a call would do nothing there, so it is a `TypeError` that names it.
  - `restoreEntryVersion` needs `fields` as well. Without it, these calls throw a `TypeError`.
  - `recordType` is an option of the call, also for export and import: `{ fields: moving, recordType: 'page' }`. `recordFieldsTransfer` refuses it with a `TypeError`.
  - `ContentArchive` has the type of the file with the fields as a parameter: `ContentArchive<FieldsExportManifest>`. `ExportFieldsOptions` and `ImportFieldsOptions` are gone.
  - An import refuses a file with fields of a record of another type at once, with the `ContentImportError` for fields that don't belong to its entries.
  - On Postgres, the `operationId` of going back to one version is refused for another version, also when both have the same text. D1 did that already.
  - Of two calls of `saveEntry` for a new entry with the same `operationId` at the same moment, the second one waits on Postgres and then changes nothing.
  - Publishing an import works when it replaces an entry or a term with another date of creation than in the file, for example one that is here under another id. It was refused before. The date that is here stays.

### Patch Changes

- Updated dependencies [a6134be]
  - @openprim/util@0.7.0
  - @openprim/db@0.5.2

## 0.5.2

### Patch Changes

- ea2e8a5: - Publishing an import on PostgreSQL writes the values of a group in parts of 500 rows, so the number of values in one statement has a limit.
  - Publishing an import on D1 no longer names all its records and groups in one value of a statement, which many records with several groups could make longer than D1 takes.

## 0.5.1

### Patch Changes

- c575a18: On D1, the blocks of a record can take up to 1.95 MB when your `blockPolicy` allows it. It was 1 MB. `saveBlocks` can change and shorten a page of that size. `saveEntry` first keeps what was there as a version, so there the fields and blocks of an entry have to fit into 1.95 MB together.
  
  A backup of a field group or a block takes `codeBlocks` into account: `exportFieldsBackup`, `applyFieldGroupChange`, `applyFieldBlockChange` and `restoreFieldsBackup` work with records that have a block from your code.
- 3d87564: On D1, a change of an entry, a content type, a field group, a block or an options page takes up to 900 statements in one batch, with those of your `onChange` and of your own checks. It was 50, although D1 counts a batch as one query.
- 3d87564: Imports of fields:
  
  - D1 takes much larger files. The values of all these records together could have 1 MB, and the whole file 2 MB. Now each record can have up to 1.95 MB with what it replaces, and a file about 8,000 records and versions. An import that you started before goes on.
  - An import on D1 can be undone, too, when the names of two fields begin alike, such as `rows` and `rows_two`.
  - Publishing on PostgreSQL writes the values of a group with one statement, so the site waits for a shorter time.
- 1850c39: Imports with `onConflict: 'replace'`:
  
  - When a read-only field of a record that is here already would change, the import needs `fields.editReadOnly`, as `setValues`, `saveBlocks` and `saveEntry` do. The preview names the record and the field with the kind `unauthorized`, and `startImport` and `startFieldsImport` refuse with the status 403. Publishing and undoing such an import need the right, too. New records and values that stay the same come as before.
  - A record keeps its fields and blocks when `omissions` of the file says that they could not be exported.
  - On D1, an import that replaced a field group or a block with a definition of more than 100 KB can be undone.
- 7bc8aa1: Imports with fields:
  
  - `onConflict: 'replace'` leaves an entry with the fields and blocks of the file, also when the file has none for it. For other records, name them in `replaceRecords` of `startFieldsImport`.
  - `onConflict: 'keep'` no longer stops when a field group or a block is another one here. It stays the current one, and the values of the file come with their own version of it.
  - When a shared block is missing here, the error names it, as `reusableBlock:<id>`.
  - `exportFields` with more than 10,000 records is refused with the code `too-large` and says how many there are.
  - A field group or block that you create or change after an import gets the next free version number.
- c575a18: `restoreFieldsRevision` and `restoreEntryVersion` name every value of the version that did not come back. `kept` now also has the values whose field is gone or has another type since.
  
  A read-only field that is required and was empty already does not stop `setValues` and `saveBlocks` for somebody without the right `fields.editReadOnly`. That happens when a block or row comes back from an older version and the field has no default. For the same reason `validateBlockDocument` and imports take a block or row without it. `setBlockDocument` and a change of a field group ask for it, except where it was empty already.
- Updated dependencies [338591b]
- Updated dependencies [69bc953]
  - @openprim/util@0.6.1
  - @openprim/db@0.5.1

## 0.5.0

### Minor Changes

- 6eb9998: `@openprim/content/fields` loads, saves and restores an entry together with its fields and blocks, on Postgres and D1. All of it is saved, or nothing, and it is kept as one version. `@openprim/content` now depends on `@openprim/fields`.
  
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
- 67302c1: A block document that names a block, or a version of a block or field group, that does not exist is wrong input. `handleFields` answers 422 with `FIELDS_INVALID`.
  
  | Before | After |
  | --- | --- |
  | `validateBlockDocument` throws `FieldsLifecycleError` with `code: 'integrity'`, or `FieldDefinitionIntegrityError` for a field group | `FieldsLifecycleError` with `code: 'validation'` and the place in `field`. Inside a reusable block, which is stored already, nothing changes |
  | `setBlockDocument` takes an empty text in a required field of a block | `saveBlocks`, `saveEntry` and `handleFields` refuse it for a block that is new or changed in this save, as `setValues` does. The error has `code: 'validation'` and names the block and the field. A stored block that nobody touched can stay |
- 8695031: A change that takes more than one statement is saved as a whole: in a transaction on Postgres, in one batch on D1. A Postgres client that has no transactions is refused with a clear error, before anything is written.
  
  | Before | After |
  |---|---|
  | `drizzle(neon(url), { schema })` from `drizzle-orm/neon-http`, for changes in `@openprim/comments` and `@openprim/menus` | `neon(url, schema)` from `@openprim/db/neon` |
  | the same for changes in `@openprim/content` and `@openprim/fields`, for `deleteSubmission` with `onChange`, and for the default language in `@openprim/i18n-content` | the same |
  
  The versions and autosaves of an entry, and previews and backups of field definitions, need such a client for reading too. All other reading works without transactions.
  
  `importContent` with `mode: 'merge'` still saves entry by entry, so that a long import does not hold up others. When it stops halfway, run it again.
  
  Any other Drizzle client works as it is, or through `fromDrizzle(client)` from `@openprim/db`. Update these packages and `@openprim/db` together.
- 6689bde: Fields come with their route and a client for the browser:
  
  - `handleFields(request, { db, origin, actor, mayEdit })` from `@openprim/fields/http` loads and saves the values and blocks of a record, its versions, and options pages. `mayEdit` says who may change a record, and an options page names its own rights. With `definitions`, people can also create and change groups, blocks and options pages.
  - `httpFields('/api/admin/fields')` from `@openprim/fields-react` speaks to it. `getValues` and `getBlocks` give what is stored, its version, and the definitions that an editor needs.
- 3d6782b: Content moves to another site together with its fields and blocks, with the same calls on Postgres and D1. Nobody sees any of it before `publishImport`, then everybody sees all of it, and `undoImport` takes it back.
  
  ```ts
  import { exportContent, startImport, continueImport, publishImport, undoImport } from '@openprim/content/migrate'
  
  const file = await exportContent(db, actor, { types: ['post'], revisions: true, fields: { authorization } })
  
  const options = { sanitize, fields: { authorization } }
  let job = await startImport(otherDb, actor, file, { ...options, onConflict: 'keep' })
  while (job.state === 'applying') job = await continueImport(otherDb, actor, job.id, file, options)
  do job = await publishImport(otherDb, actor, job.id, options)
  while (job.state === 'publishing')
  ```
  
  Fields that do not belong to content have the same calls in `@openprim/fields/migrate`. The calls that work in smaller steps are gone, with their D1 twins. An import that was started with them can be continued, published and undone with the new calls and the same `authorization`: its id is the `hostSessionId` that you gave.
  
  | Before | After |
  | --- | --- |
  | `parseContentImport(bytes, limits)`, then `planContentImport(db, actor, authorization, bundle, { scope, conflictPolicy })` or `planContentImportD1` from `@openprim/content` | `previewImport(db, actor, file, options)` from `@openprim/content/migrate`. `file` is what `exportContent` gave, and its types are the scope |
  | `startContentImport(tx, actor, journal, authorization, bundle, { plan, staging, operationId })`, `prepareStartContentImportD1` | `startImport(db, actor, file, { ...options, id, onConflict })`. `id` is yours, a UUID, or comes back as `job.id` |
  | `conflictPolicy: 'reject' \| 'preserve' \| 'mappedReplacement'` | `onConflict: 'refuse' \| 'keep' \| 'replace'`. A type, status, group, block or options page that is the same here is no conflict any more, and `keep` leaves an entry with its fields, blocks and versions |
  | `resumeContentImport(tx, actor, journal, authorization, bundle, sessionId, command, { sanitize, capabilities })`, `prepareResumeContentImportD1` | `continueImport(db, actor, id, file, options)`, while the state is `applying` |
  | `publishContentImport(tx, actor, journal, authorization, onChange, sessionId, command)`, `preparePublishContentImportD1` | `publishImport(db, actor, id, options)` |
  | `rollbackContentImport`, `prepareRollbackContentImportD1`, `planPublishedContentImportReverse`, `planPublishedContentImportReverseD1`, `reversePublishedContentImport`, `prepareReversePublishedContentImportD1` | `undoImport(db, actor, id, options)`, before or after it was published |
  | `capabilities: { validateMediaRef }` | `mayUseMedia: (media) => boolean` in `options` |
  | `authorization` and `onChange` as arguments | `authorization` and `onChange` in `options`. Without `authorization`, the person needs `content.import` and the rights of the types |
  | `command`, `operationId`, `plan` and the `journal` of `createDbContentImportJournal()` | nothing. The calls read where the import is |
  | `ContentImportError`, `OnContentImportChange`, `ContentImportLifecycleEvent`, `ContentImportAuthorization`, `ContentImportAuthorizationInput`, `ContentImportErrorCode` from `@openprim/content` | the same names from `@openprim/content/migrate` |
  | `exportFields(db, { groups, entities, includeRevisions, includeBlocks, includeOptions }, context)` and `exportFieldsD1` from `@openprim/fields` | `exportFields(db, actor, { groups, records, revisions, blocks, optionsPages }, options)` from `@openprim/fields/migrate`. A record is `{ type, id }` |
  | `parseFieldsImport(bytes, limits, registry)`, then `planFieldsImport(db, scope, parsed, policy, remappers, registry, codeRegistry, context)` or `planFieldsImportD1` | `previewFieldsImport(db, actor, { file, types, remap }, options)` from `@openprim/fields/migrate` |
  | `startFieldsImport(tx, plan, staging, command, registry, codeRegistry, context, onChange)`, `prepareStartFieldsImportD1` | `startFieldsImport(db, actor, { file, id, onConflict, types, remap }, options)` |
  | `policy: 'reject' \| 'preserveDestination' \| 'replaceMapped'` | `onConflict: 'refuse' \| 'keep' \| 'replace'` |
  | `resumeFieldsImport`, `prepareResumeFieldsImportD1` | `continueFieldsImport(db, actor, { id }, options)`, while the state is `applying` |
  | `publishFieldsImport(tx, importId, command, …)`, `preparePublishFieldsImportD1` | `publishFieldsImport(db, actor, { id }, options)` |
  | `rollbackFieldsImport`, `prepareRollbackFieldsImportD1`, `planPublishedFieldsImportReverse`, `planPublishedFieldsImportReverseD1`, `reversePublishedFieldsImport`, `prepareReversePublishedFieldsImportD1` | `undoFieldsImport(db, actor, { id }, options)` |
  | `codeRegistry: { version, groups, optionsPages, blocks, canonicalHash }` | `codeGroups`, `codePages` and `codeBlocks` in `options` |
  | `registry` and `context` as arguments | `fieldTypeRegistry`, `authorization` and the rest of the context in `options`, with `sanitize` for `sanitizer: { sanitizeHtml }`, and the person as `actor` |
  | `isFieldsImportError` and the types `FieldsExportManifest`, `FieldsImportConflict`, `FieldsImportErrorCode`, `FieldsImportEvent`, `FieldsImportRemappers`, `OnFieldsImportChange` from `@openprim/fields` | the same names from `@openprim/fields/migrate` |
  
  An import takes block documents with their blocks: the ones that people made come along, and for the ones in your code, give `codeBlocks`. Documents can be as large as the `blockPolicy` of the other site allowed, and blocks that are switched off stay as they are. What the file needs and the site does not have, such as a shared block, is a conflict before anything starts.
  
  On D1, `previewImport` and `previewFieldsImport` say in `tooBig` when a file does not fit, with its size or the number of statements, and starting it is refused with `CONTENT_IMPORT_TOO_BIG` or `FIELDS_IMPORT_TOO_BIG` (413). A site that has more than 45 entries of a type takes imports of that type, and an import can have more than 50 statements. Postgres has no such limits.
  
  Gone without a replacement: `prepareStagedContentImportGuardD1`, `estimateRollbackContentImportD1`, `prepareStagedFieldsImportGuardD1` and `estimateRollbackFieldsImportD1`. The same goes for these types of `@openprim/content`: `ContentImportD1StatementBudget`, `ContentImportD1PreparationDb`, `ContentExportBundle`, `ContentImportLimits`, `ContentImportConflictPolicy`, `ContentImportMappingNamespace`, `ContentImportMappingKey`, `ContentImportMappings`, `ContentImportCapabilityBranch`, `ContentImportRequiredAuthority`, `ContentImportScope`, `ContentImportPlan`, `ContentImportStaging`, `ContentImportSection`, `ContentImportSession` (use `ImportJob`), `ContentImportCommandKind`, `ContentImportCommandClaim`, `ContentImportCommand`, `ContentImportDependencies`, `ContentImportJournal`, `ContentImportD1TerminalContribution`, `ContentImportD1RollbackEstimate`, `ContentPublishedReversePlan` and `ContentPublishedReverseCommand`. And for these of `@openprim/fields`: `FieldsRevisionExport`, `FieldDefinitionVersionExport`, `FieldBlockDefinitionVersionExport`, `FieldsImportLimits`, `FieldsImportD1PreparationDb`, `FieldsImportD1RollbackEstimate`, `FieldsImportConflictPolicy`, `ParsedFieldsImport`, `FieldsImportScope`, `FieldsImportRequiredAuthority`, `FieldsImportPlan`, `FieldsImportStaging`, `FieldsImportSection`, `FieldsImportJournal` (use `FieldsImportJob`), `FieldsImportCommand`, `FieldsPublishedReversePlan`, `FieldsPublishedReverseCommand` and `FieldsExportSelection`.
- ff71a31: Who does something is `{ userId, capabilities, tenantId? }` everywhere, the same as what `auth.require` gives you, and it is always the second argument of a call. For your own timers and scripts there is `system` from `@openprim/util/actor`, which may do everything.
  
  | Before | After |
  |---|---|
  | type `ContentPrincipal`: `{ id, capabilities: new Set(['post.publish']), member, system, tenantId }` | `{ userId, capabilities: ['post.publish', 'content.members'], tenantId }`, or `system` |
  | `authorizeContentAction({ principal, … })`, `buildContentQueryPredicate(query, { principal, types, statuses })`, `context.principal` in hooks | the same with `actor` |
  | `ContentAuthorizationError.principalId` | `userId` |
  | type `FieldsPrincipal`, and `principal: { id, capabilities: new Set([…]) }` in the `FieldsContext` | `actor: { userId, capabilities: […] }` |
  | `FieldAuthorizationError`, `isFieldAuthorizationError` (`FIELD_FORBIDDEN`) from `@openprim/fields` | `PermissionDeniedError`, `isPermissionDeniedError` from `@openprim/util/actor` (`PERMISSION_DENIED`) |
  
  Categories, and the export and import of one file with everything, throw `PermissionDeniedError` too when a right is missing. Receipts and hashes that are saved already stay valid.
- d922dbc: The calls that create and change field groups, blocks and options pages work the same on Postgres and on D1. Each one saves everything itself, in a transaction or in one D1 batch, and starts again when something changed in between. Inside a transaction of yours, pass that transaction.
  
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
  | types `FieldsDestructiveEffects`, `FieldsDestructiveDependencies`, `FieldsDestructiveEffectEvent`, `FieldsGroupMigrationEffects`, `FieldsImportEffects` | `FieldsDefinitionChangeOptions`, `FieldsDefinitionEvent`, `OnFieldsImportChange` |
  | types `D1FieldGroupCreateInput`, `D1FieldGroupChangeDependencies`, `D1FieldGroupRetentionStrategy`, `D1FieldGroupChangeStrategy`, `D1FieldGroupBackupRestoreSource`, `D1FieldGroupBackupRestoreInput`, `D1FieldBlockCreateInput`, `D1FieldBlockChangeInput`, `D1FieldBlockBackupRestoreSource`, `D1FieldBlockBackupRestoreInput`, `D1FieldBlockDefinitionAuthority`, `D1OptionsPageMutationInput`, `D1OptionsPageDeactivationInput`, `D1OptionsPageBackupRestoreSource`, `D1OptionsPageBackupRestoreInput`, `D1OptionsPageBackupRestorePreview` | `FieldsDefinitionOptions`, `FieldsDefinitionChangeOptions`, `FieldGroupChangeStrategy` |
- 581d293: Blocks, options pages and versions of a record have the shape of all other calls: the database, the person, what to do, and your options. They work the same on Postgres and on D1, start a transaction or a batch themselves, and tell `onChange`, whose queries are saved together with the change. Inside a transaction of yours, pass that transaction as `db`.
  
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
- a0b3783: Fields have one system now. Every field type works on every record, on Postgres and on D1, with the same calls.
  
  - `registerFieldGroups(db, groups)` tells the database about the groups in your code, once when the app starts. After that you only name a group by its key.
  - `setValues` keeps the fields that you leave out. It can check that nobody else saved in the meantime, does a repeated change once, and saves your own queries together with the values (`onChange`).
  - `pushSchema(db)` creates the tables, and `moveOldFields(db, { groups })` copies what earlier versions stored.
  - `setValues` changes a field with `readOnly` only when `actor` has the right `fields.editReadOnly`, or is `system`.
  - What is stored can always be read, however long it is. The limit of 1 MB for one value counts when you save it, and the error names the field.
  - On Postgres, a long text or a file with a lot of `meta` fits. `pushSchema` replaces two indexes for it, and so does the migration of Drizzle Kit.
  - Rich text and files inside a repeater or a group get the same checks as those at the top.
  
  | Before | After |
  |---|---|
  | `fieldsMigrationSql()`, one text | `await pushSchema(db)`, or `fieldsMigrationSql('postgres')` and `fieldsMigrationSql('d1')`, a list of statements |
  | `fieldsRecursiveEavForwardMigrationSql(adapter)`, `fieldsRuntimeMigrationSql(adapter)` | `fieldsMigrationSql(adapter)` |
  | `fieldsRecursiveEavReverseMigrationSql` | gone |
  | `planFieldsRecursiveEavMigration`, `readFlatFieldValues`, `snapshotFlatFieldsCorpus`, `fieldDefinitionRefsForPlan`, `parseLegacyMultipleValueJson`, `FIELDS_RECURSIVE_EAV_MIGRATION_ID` and code of your own that writes the plan | `await moveOldFields(db, { groups })` |
  | `const group = defineFieldGroup({ key, label, location, fields })`, and `codeGroups: [group]` in every call | `await registerFieldGroups(db, [{ key, label, location, fields }])` at the start |
  | `setEntityValues(db, { id, canEditFields: true }, { ref: { entityType: 'product', entityId }, groupId: 'specs', resolved, values: { material: 'Oak' } })`, which removed the fields that were left out | `setValues(db, { userId, capabilities: ['fields.edit'] }, { type: 'product', id }, { specs: { material: 'Oak' } })`, which keeps them. `null` removes a field |
  | `setEntityValues(…, { resolveRef })` | `setValues(…, { mayLink })` |
  | `getEntityValues(db, { entityType, entityId }, { entityType, codeGroups })`: `{ material }` | `(await getValues(db, { type, id })).values`: `{ specs: { material } }` |
  | `deleteEntityValues(db, { entityType, entityId })` | `removeValues(db, actor, { type, id })` |
  | a group for one `subType`: `resolveGroups(db, { entityType, subType, codeGroups })` | `setValues(…, { where: { subType } })` |
  | `listGroups`, `resolveGroups` | `resolveFieldGroups(db)` |
  | `createGroup(db, actor, group)` | `createFieldGroup(db, actor, { definition: group, operationId }, { authorization })` |
  | `updateGroup`, `deleteGroup` | `previewFieldGroupChange`, then `applyFieldGroupChange` |
  | `defineFinalFieldGroup`, `resolveFinalFieldGroups` | `defineFieldGroup`, which also takes the short form, and `resolveFieldGroups` |
  | types `CodeFinalFieldGroup`, `ResolvedFinalFieldGroup` | `CodeFieldGroup`, `ResolvedFieldGroup` |
  | types `LegacyFieldGroup`, `LegacyFieldDefinition`, `LegacyFieldType` | `SimpleFieldGroup`, `SimpleFieldDefinition`, `SimpleFieldDefinition['type']` |
  | types `TextField`, `TextAreaField`, `NumberField`, `BooleanField`, `SelectField`, `DateField`, `ColorField`, `UrlField`, `EmailField`, `MediaField`, `RelationshipField`, `BaseField` | `Extract<SimpleFieldDefinition, { type: 'text' }>` and so on |
  | types `LocationRule`, `FieldOrigin` | `SimpleFieldGroup['location']`, `'code' \| 'db'` |
  | types `MediaRef`, `RelRef`, `ScalarValue` | `MediaFieldRef`, `EntityFieldRef`, `unknown` |
  | type `EntityId` | `string` |
  | `isFieldGroupConflictError(error)`, `isFieldStoreError(error)` | `isFieldValuesChangedError(error)` for a save that came too late |
  | `canonicalFieldsMigrationHash`, `escapeFieldPathSegment`, `fieldPath` from `@openprim/fields/migrate` | from `@openprim/fields` |
  | type `RelRefResolver` | `SetValuesOptions['mayLink']` |
  | type `FieldValueMap` (values of one record), `FieldValue`, `ResolvedFieldGroup` of the older kind | `RuntimeFieldValueMap` for one group, `GroupedValues` for a record |
  | `Actor` is `{ id, canEditFields, canManageGroups }` | `{ userId, capabilities }` with `fields.edit` |
  | `previewFieldsCodeReconciliation`, `applyFieldsCodeReconciliation` | `registerFieldGroups` for groups. Blocks and options pages: `createFieldBlock`, `createOptionsPage` |
  | `FieldGroupConflictError`, `FieldStoreError` and their `is…` functions | gone. A save that came too late throws `FieldValuesChangedError` (409) |
  | a file field gives `{ key, url, mime, meta }` | `{ id, kind: 'file', mimeType }`, where `id` is the key. Ask your storage for the address |
  | a relation gives `{ entityType, entityId }`, a date gives a `Date` | a list of `{ entityType, id }`, and `'2026-12-24'`, which is the day in UTC |
  | a file field with `accept` | the same, and `setValues(…, { media })`, which tells the type and size of a file |
  | groups for two kinds of records with the same key, for example `specs` for `product` and for `brand` | a key belongs to one group: `product_specs` and `brand_specs`. Give `moveOldFields` the groups with the key that they had, and it changes the key. Everywhere else, use the new keys |
  
  No longer exported from `@openprim/fields`:
  
  | Before | After |
  |---|---|
  | `FIELD_TYPES` | the type `FieldType`, or the list `COMPLETE_FIELD_TYPES` of `@openprim/fields-react` |
  | `FIELD_KEY_RE`, `isMultipleCapable`, `FIELD_DEFINITION_LIMITS`, `validateConditionalDependencies` | `parseFieldGroupDefinition` checks a group, and `parseFieldDefinition` one field |
  | `FIELD_VALUE_LIMITS`, `validateValues(group, values)` | `setValues` checks what it saves, and `validateFieldValue` one value |
  | `typedValues`, `InferValues` | `(await getValues(db, ref)).values[key]`, with a type of your own |
  | `assertNoCrossGroupFieldKeyConflict`, `assertNoCodeKeyShadow` | nothing. Values are kept by group, so two groups can have a field with the same key |
  | `assertCanEditFields(actor)` | `assertCan(actor, 'fields.edit')` from `@openprim/util/actor` |
  | `assertCanManageGroups(actor)` | your `authorization`, which the calls that change definitions ask |
  | the classes `FieldDefinitionVersionError`, `FieldDefinitionIntegrityError` | `isFieldDefinitionVersionError(error)`, `isFieldDefinitionIntegrityError(error)` |
  | `FieldsStoreContractError`, `FieldsHeadlessError`, `isFieldsStoreContractError`, `isFieldsHeadlessError`, type `FieldsStoreErrorCode` | `error.name` and `error.code` |
  | `FieldsImportError` | the same name from `@openprim/fields/migrate` |
  | `legacyFieldToFinalDefinition`, `legacyFieldGroupToFinalDefinition` | `defineFieldGroup`, which also takes the short form |
  | `materializeLegacyFieldDefinitionVersion`, `referencedFieldDefinitionVersions`, and the types `FieldsMigrationCorpusCheckpoint`, `MigratedFieldValueNode`, `FieldsRecursiveEavMigrationPlan`, `FieldsAdapterKind`, `FieldsFlatCorpusReader` | `moveOldFields`, with the types `MoveOldFieldsOptions` and `MovedFields` |
  | `sanitizeFieldHtml`, `isSanitizedFieldHtml`, `assertSerializableFieldPresentation` | `formatFieldValue`, which cleans rich text with your `sanitizer` |
  | `serializeFieldValue`, `deserializeFieldValue`, `isCanonicalFieldValuePath` | `encodeFieldValueNodes`, `decodeFieldValueNodes` |
  | `repeaterRows(value)`, `flexibleRows(value, layoutKey)` | `value`, `value.filter((row) => row.layoutKey === layoutKey)` |
  | `evaluateConditionalRule(rule, values)`, `resolveConditionalPath` | `evaluateConditionalLogic([[rule]], values)` |
  | `queryFieldEntities`, `validateFieldsEntityQuery`, `resolveQueryFieldPath`, and the types `FieldPredicate`, `FieldsEntityQuery`, `FieldsAuthorizedQueryScope`, `FieldsEntityQueryAdapter` | `queryEntities(db, { entityType, facets })` and the type `Facet`. It looks at the fields of a group itself, not inside its rows |
  | `validateBlockPublication` | `validateBlockDocument` |
  | `createFieldsAutosave`, `pruneFieldsAutosaves`, and the types `FieldsAutosaveMutation`, `FieldsAutosaveRetentionPolicy` | `captureFieldsRevision` with `FieldsRevisionCommand`, which keeps a version |
  | `predictPublishedFieldsImportCorpus`, `fieldsExportManifestHash` | nothing. `publishFieldsImport` of `@openprim/fields/migrate` checks this itself |
  | types `FieldsDefinitionEffects`, `FieldsCodeReconciliationPlan` | `FieldsDefinitionChangeOptions`, and nothing for the plan |
  | type `ScalarChoice` from `@openprim/fields/schema` | `string \| number` |
  | types `FieldInputProps`, `FieldInputRegistry` from `@openprim/fields-react` | `ReactFieldSurfaceProps`, `ReactFieldSurfaceRegistry` |
  
  In `@openprim/fields-react`:
  
  | Before | After |
  |---|---|
  | `<FieldValuesForm groups onSubmit />` | `<CompleteFieldValuesEditor fields={group.fields} value onChange />`, once per group |
  | `<FieldGroupEditor />`, `useFieldGroupBuilder` | `<FieldGroupDefinitionBuilder value onChange />` |
  | types `EntityRef`, `EntityType`, `FieldValueMap`, `FieldGroup`, `ResolvedFieldGroup`, `FieldDefinition`, `FieldValue` from `@openprim/fields-react` | `EntityRef`, `EntityType`, `RuntimeFieldValueMap`, `FieldGroup`, `ResolvedFieldGroup`, `AnyFieldDefinition` from `@openprim/fields`, and `unknown` for one value |
  | `FieldsProvider`, `useFieldsClient`, `FieldsClient`, `useEntityFields`, `useFieldValues`, `referenceInputs` | gone: load and save the values yourself, and pass them as `value` |
  
  **What you have to do:** stop the older version of your app, run `pushSchema` (or generate a migration with Drizzle Kit), then `moveOldFields` with the groups from your code, until `done` is true. Until then, every call that reads or saves values throws and says so.
  
  `moveOldFields` throws, before it copies anything, when a value belongs to a group or field that it can't find. Add the group, or name what you don't need any more: `moveOldFields(db, { groups, leave: ['old_group.title'] })`.
  
  The tables `field_values` and `field_groups` stay as they are, so nothing is lost if you have to go back. What the older version saves after that is not copied again.
- 617d05d: Going back to a version works for everybody who may change the record, also when it has read-only fields. Without the right `fields.editReadOnly`, `restoreFieldsRevision` keeps today's value of every read-only field instead of throwing `is read-only`. That includes the blocks and rows that are still there. In a block or row that was gone, the field gets its `defaultValue`, or nothing. With the right, everything comes back as it was.
  
  - The answer has `kept`, the names of the read-only fields that differ from the version, for example `['sale.price']`, so your page can say so. `restoreRevision` of `httpFields` gives it too, and so does `restoreEntryVersion` of `@openprim/content/fields` when there are any.
  - `setOptionsValues` keeps the fields that you leave out, so a read-only field can be left out there. In a block, send back the value that you read.
  - `setValues`, `saveBlocks`, `handleFields` and `saveEntry` have the same rule for read-only fields as `setBlockDocument` and `setOptionsValues`.
  - `BlockDocumentEditor` starts a new block with the `defaultValue` of its fields, also of the read-only ones.
  
  A page can have an old and a new version of the same block or field group. Each block is checked with its own version, and `BlockDocumentEditor` always offers the newest one. `definitionVersions` of a block document names the newest version that it has.
  
  What is too large for D1 throws `too-large` (`FIELDS_TOO_BIG`, 413) in backups and changes of definitions, too.
  
  **What you have to do:** show `kept` where people go back to a version. Your own code passes `system` from `@openprim/util/actor` as the actor to change read-only fields.
- 5a733ea: `previewFieldsBackupRestore` and `restoreFieldsBackup` ask for the same rights on Postgres and on D1, before anything is written:
  
  - `manageDefinitions` on the group, block or options page in the backup, named by its key, and the right to migrate.
  - `write` on every record in the backup. For an options page, that is `{ entityType: 'options', entityId: key }`.
  - For an options page also its `manageCapability`, both of the page as it is now and of the one in the backup.
  
  A group, block or page that your code owns is not replaced by a backup. On Postgres, `codeGroups`, `codeBlocks` and `codePages` in the options count here, too, so a page can come back below a page from your code.
  
  **What you have to do:** let `authorization.assert` allow `manageDefinitions` for `fields-group-definition`, `fields-block-definition` and `fields-options-definition` to people who restore backups.
- 7a45b5d: On Postgres, saving the values, blocks or a version of a record waits at most ten seconds for an import or a change of a definition. Then it throws a `FieldsLifecycleError` with the code `busy`, which visitors see as `FIELDS_BUSY` (503), and the same call can be tried again. A `lock_timeout` that your transaction has counts instead.
  
  What is too large for one row of D1, such as a version of a very large record, throws with the code `too-large`: `FIELDS_TOO_BIG` (413).
  
  On D1, undoing an import puts back all values with a few statements, so a larger import can be undone too.
- e11398f: Undoing an import of fields asks for the same rights as the import: to change each group, block and options page that it puts back, to change them for every type of record that uses them, and to write the values of an options page. Planning the undo asks for them, and so does the undo itself. Without one of them the call throws `access-denied` and nothing changes.
  
  On D1, undoing an import that replaced an options page works.
- d59394c: What an unfinished import brought in stays hidden by itself, in every call that reads content types, statuses, field groups, blocks and options pages.
  
  | Before | After |
  |---|---|
  | `resolveFieldGroups(db, { publishedOnly: true })` | `resolveFieldGroups(db)` |
  | `resolveFieldDefinitionVersion(db, key, revision, { publishedOnly: true })` | `resolveFieldDefinitionVersion(db, key, revision)` |
  | your own condition on `host_session_id` | nothing |
  
  Publishing or reversing an import looks once more whether entries of other content types have a status that the import changes, and then changes nothing and says so. For such a status, the plan asks for the rights on every type whose entries can have it, also a type without `statusKeys`. Reversing an import on D1 puts back everything that it replaced: content types, statuses, entries with their pictures, and versions.
  
  `publicError` from `@openprim/util` knows more errors: changes of content types and field groups that are wrong or out of date, imports and exports that are refused, wrong settings, and an unknown language or field in `@openprim/i18n-content`.

### Patch Changes

- 87e0272: On D1, a record with more than 1 MB of values can be changed and shortened. One version of a record, with its values and blocks, can have about 1.9 MB there. `captureFieldsRevision` refuses a larger one with `code: 'validation'`.
- 1f89263: A record can have as many blocks as the block policy allows, also blocks in blocks. With a `blockPolicy` of your own that can be more than the default, and `getBlockDocument`, `getValues`, versions, exports and changes of definitions read all of them without that policy.
- 468f53e: Shorter names, and one word for one thing. What you get from a provider or a database has its name: `resend(key)`, `paypal(options)`, `nodePg(url, schema)`. One secret is an argument of its own, with the options behind it. A store in your database starts with `db`, and stand-ins for tests say what they are.
  
  `resend`, `ses`, `postmark`, `brevo` and `sendgrid` check the message themselves and take `retry`, so `createMail` is only for a provider of your own. `nodePg` takes an address and opens the pool for you, and `db.close()` ends it. `sandbox: true` in `paypal`, `paypalHolds` and `paypalSaved` talks to PayPal's test site.
  
  The functions for email, `anthropic`, `openaiCompat`, `paypal`, `paypalHolds` and `paypalSaved` refuse a key that is missing, empty or not text when you call them, and not only at the first request. `openaiCompat('', { baseUrl })` is for a server of your own that needs no key.
  
  | Before | After |
  |---|---|
  | `makeAnthropicAdapter({ apiKey: key, ...more })` from `@openprim/ai/anthropic` | `anthropic(key, { ...more })` |
  | `makeGoogleAdapter({ apiKey: key, ...more })` from `@openprim/ai/google` | `google(key, { ...more })` |
  | `makeOpenAiCompatAdapter({ apiKey: key, ...more })` from `@openprim/ai/openai-compat` | `openaiCompat(key, { ...more })` |
  | `makeVercelEvaluationAdapter` from `@openprim/ai/vercel-evaluation` | `vercelEvaluation` |
  | `makeSystemOneEvaluationAdapter` from `@openprim/ai/systemone-evaluation` | `systemOneEvaluation` |
  | `makeMockAdapter` from `@openprim/ai/mock` | `createMock` |
  | `makeMockEvaluationAdapter` from `@openprim/ai/mock` | `createMockEvaluation` |
  | `AnthropicCreds` from `@openprim/ai/anthropic` | `AnthropicOptions` |
  | `GoogleCreds` from `@openprim/ai/google` | `GoogleOptions` |
  | `OpenAiCompatCreds` from `@openprim/ai/openai-compat` | `OpenAiCompatOptions` |
  | `new PaypalProvider(options)` from `@openprim/billing/paypal` | `paypal(options)` |
  | `createCache(createKvBackend(kv))` from `@openprim/cache/kv` | `kvCache(kv)` |
  | `createCache(createRedisBackend(redis))` from `@openprim/cache/redis` | `redisCache(redis)` |
  | `createRedisBackend(redis)` and `createRedisRefreshLock(redis)` from `@openprim/cache/redis`, each by itself | `sharedRedis(redis).backend` and `sharedRedis(redis).lock` |
  | `createKvBackend(kv)` from `@openprim/cache/kv`, by itself | gone. `kvCache(kv)` is the whole cache |
  | `createDurableObjectSnapshotStore` from `@openprim/cache/snapshot/durable-object` | `durableObjectSnapshots` |
  | `makeSettlementDispatch` from `@openprim/commerce-checkout/webhook` | `createSettlementDispatch` |
  | `createDbSettingsStore` from `@openprim/content/settings` | `dbSettings` |
  | `createContentSearchProvider` from `@openprim/content` | `createContentSearch` |
  | `createNodePgClient({ pool: new pg.Pool({ connectionString: url }), schema, ...more })` from `@openprim/db/postgres/node-pg` | `nodePg(url, schema, { ...more })` from `@openprim/db/node-pg` |
  | `createNodePgClient({ pool: new Pool({ connectionString: url }), schema, ...more })` | `nodePg(url, schema, { ...more })` |
  | `createNodePgClient({ pool, schema, ...more })` | `nodePg(pool, schema, { ...more })` |
  | `createPostgresJsClient({ connectionString: url, schema, ...more })` from `@openprim/db/postgres-js` | `postgresJs(url, schema, { ...more })` |
  | `createPostgresJsClient({ connectionString: url, ...more })` | `postgresJs(url, undefined, { ...more })` |
  | `createNeonServerlessClient({ connectionString: url, schema, ...more })` from `@openprim/db/neon-serverless` | `neonServerless(url, schema, { ...more })` |
  | `createNeonServerlessClient({ connectionString: url, ...more })` | `neonServerless(url, undefined, { ...more })` |
  | `createPgliteClient({ schema, ...more })` from `@openprim/db/pglite` | `pglite(schema, { ...more })` |
  | `createPgliteClient()` | `pglite()` |
  | `createPgliteClient({ ...more })` | `pglite(undefined, { ...more })` |
  | `createD1Client(binding, { schema, ...more })` from `@openprim/db/sqlite/d1` | `d1(binding, schema, { ...more })` from `@openprim/db/d1` |
  | `createD1Client(binding)` | `d1(binding)` |
  | `createD1Client(binding, { ...more })` | `d1(binding, undefined, { ...more })` |
  | `D1ClientOptions` from `@openprim/db/sqlite/d1` | `D1Options` from `@openprim/db/d1` |
  | `createDbSubmissionStore` from `@openprim/forms/store` | `dbSubmissions` |
  | `new MorningProvider(options)` from `@openprim/invoicing/morning` | `morning(options)` |
  | `new MorningProvider()` | `morning()` |
  | `new MockInvoiceProvider(issue)` from `@openprim/invoicing` | `createMockInvoicing(issue)` |
  | `new MockInvoiceProvider()` | `createMockInvoicing()` |
  | `createMorningClient` from `@openprim/invoicing/morning` | `morningClient` |
  | `createMorningIssuerVerifier` from `@openprim/invoicing/morning` | `morningVerifier` |
  | `createMorningDocumentReader` from `@openprim/invoicing/morning/read` | `morningReader` |
  | `pushInvoiceIssuersSchema` from `@openprim/invoicing/issuers` | `pushSchema` |
  | `pushInvoiceDocumentsSchema` from `@openprim/invoicing/documents` | `pushSchema` |
  | `makeResendAdapter({ apiKey: key, ...more })` from `@openprim/mail/resend` | `resend(key, { ...more })` |
  | `makePostmarkAdapter({ serverToken, ...more })` from `@openprim/mail/postmark` | `postmark(serverToken, { ...more })` |
  | `makeSendGridAdapter({ apiKey: key, ...more })` from `@openprim/mail/sendgrid` | `sendgrid(key, { ...more })` |
  | `makeBrevoAdapter({ apiKey: key, ...more })` from `@openprim/mail/brevo` | `brevo(key, { ...more })` |
  | `makeSesAdapter` from `@openprim/mail/ses` | `ses` |
  | `createMail(makeResendAdapter({ apiKey: key, ...more }))` from `@openprim/mail` | `resend(key, { ...more })` |
  | `createMail(makePostmarkAdapter({ serverToken, ...more }))` | `postmark(serverToken, { ...more })` |
  | `createMail(makeSendGridAdapter({ apiKey: key, ...more }))` | `sendgrid(key, { ...more })` |
  | `createMail(makeBrevoAdapter({ apiKey: key, ...more }))` | `brevo(key, { ...more })` |
  | `createMail(makeSesAdapter(options))` | `ses(options)` |
  | `createMail(makeResendAdapter({ apiKey: key }), { retry })`, and the same with the other providers | `resend(key, { retry })` |
  | `makeCaptureAdapter({ store, ...more })` from `@openprim/mail/capture` | `createMailCapture(store, { ...more })` |
  | `makeFakeMailAdapter` from `@openprim/mail/testing` | `createFakeMail` |
  | `makeResendScheduler({ apiKey: key, ...more })` from `@openprim/mail/schedule` | `resendScheduler(key, { ...more })` |
  | `makeBrevoScheduler({ apiKey: key, ...more })` from `@openprim/mail/schedule` | `brevoScheduler(key, { ...more })` |
  | `makeSendGridScheduler({ apiKey: key, ...more })` from `@openprim/mail/schedule` | `sendgridScheduler(key, { ...more })` |
  | `makeResendBatch({ apiKey: key, ...more })` from `@openprim/mail/batch/resend` | `resendBatch(key, { ...more })` |
  | `makePostmarkBatch({ serverToken, ...more })` from `@openprim/mail/batch/postmark` | `postmarkBatch(serverToken, { ...more })` |
  | `ResendAdapterConfig` from `@openprim/mail/resend` | `ResendOptions` |
  | `PostmarkAdapterConfig` from `@openprim/mail/postmark` | `PostmarkOptions` |
  | `SendGridAdapterConfig` from `@openprim/mail/sendgrid` | `SendGridOptions` |
  | `BrevoAdapterConfig` from `@openprim/mail/brevo` | `BrevoOptions` |
  | `SesAdapterConfig` from `@openprim/mail/ses` | `SesOptions` |
  | `makeBrevoAdapter` from `@openprim/marketing/brevo` | `brevo` |
  | `makeSelfManagedAdapter` from `@openprim/marketing/self-managed` | `createSelfManaged` |
  | `createDbNotificationStore` from `@openprim/notifications/inbox` | `dbInbox` |
  | `createInboxChannel(createDbNotificationStore(options))` from `@openprim/notifications/inbox` | `dbInbox(options)` |
  | `createInboxChannel(store)` from `@openprim/notifications/inbox`, with a store of your own | gone. Write the channel yourself: `{ channel: 'inbox', send: async (message, recipient) => … }`, which saves the message with your `store.put` and gives `{ ok: true, id }` |
  | `createEmailChannel` from `@openprim/notifications/email` | `emailChannel` |
  | `createWebPushChannel` from `@openprim/notifications/webpush` | `webPushChannel` |
  | `createRealtimeClient({ url, ...more })` from `@openprim/realtime/client` | `createRealtime(url, { ...more })` |
  | `makeQueueConsumer` from `@openprim/realtime/server` | `createQueueConsumer` |
  | `RealtimeClientOptions` from `@openprim/realtime/client` | `RealtimeOptions` |
  | `makeQuerierRecordStore` from `@openprim/record-store/querier` | `dbRecords` |
  | `makeD1RecordStore` from `@openprim/record-store/d1` | `d1Records` |
  | `makeInMemoryRecordStore` from `@openprim/record-store` | `createMemoryRecords` |
  | `createTriadRbac` from `@openprim/tenancy/rbac-triad` | `dbRoles` |
  | `createR2Storage({ bucket, ...more })` from `@openprim/uploads/storage-r2` | `r2(bucket, { ...more })` |
  | `createR2MultipartStorage({ bucket, ...more })` from `@openprim/uploads/multipart-r2` | `r2Multipart(bucket, { ...more })` |
  | `createPostgresStorage` from `@openprim/uploads/storage-postgres` | `postgresStorage` |
  | `CreateR2StorageOptions` from `@openprim/uploads/storage-r2` | `R2Options` |
  | every name with `Seller` in it from `@openprim/commerce-marketplace/settlement`, `@openprim/commerce-marketplace/documents`, `@openprim/commerce-marketplace/purchase`, `@openprim/commerce-marketplace-react/settlement`, such as `applySeller` | the same with `Vendor`, such as `applyVendor` |
  | `PaypalProvider`, `MorningProvider` and `MockInvoiceProvider` as classes, for `new`, `extends` or `instanceof` | only types. `paypal(options)`, `morning(options)` and `createMockInvoicing(issue)` make them |
  | `stripe(options)` from `@openprim/billing/stripe` and `morning(options)` from `@openprim/billing/morning`, with options of the type `unknown` | the options need their type: `StripeCreds` or `MorningCreds` |
  | `getProvider`, `setProviderFactories`, and the types `BillingProviderName`, `ProviderFactory` and `ProviderFactories` from `@openprim/billing` | gone. Call `stripe(options)`, `morning(options)` or `paypal(options)` from its own path |
  | `getAdapter`, `registerMarketingAdapter`, and the types `MarketingAdapterName`, `MarketingAdapterFactory` and `MarketingAdapterDeps` from `@openprim/marketing` | gone. Call `brevo(options)` or `createSelfManaged(options)` from its own path, with `complianceStore` in the options |
  | `createSharedCache({ backend: createRedisBackend(redis), lock: createRedisRefreshLock(redis), namespace })` | `createSharedCache({ ...sharedRedis(redis), namespace })` |
  | `defineForm(form)` from `@openprim/forms` gives `{ ok, value }` | it gives the form, or throws a `FormDefinitionError`. `parseForm(form)` gives `{ ok, value }`, for a form out of your database |
  | `client.subscribe(listener)` and `client.retain()` of `@openprim/realtime/client`, for one kind of event | `const stop = live.on('order.paid', listener)`, which connects, too. The others stay |
  
  The import paths:
  
  | Before | After |
  |---|---|
  | `@openprim/db/postgres/node-pg` | `@openprim/db/node-pg` |
  | `@openprim/db/postgres/postgres-js` | `@openprim/db/postgres-js` |
  | `@openprim/db/postgres/neon-serverless` | `@openprim/db/neon-serverless` |
  | `@openprim/db/postgres/pglite` | `@openprim/db/pglite` |
  | `@openprim/db/sqlite/d1` | `@openprim/db/d1` |
  
  And the words in options, props and results. The columns in your database keep their names:
  
  | Before | After |
  |---|---|
  | `quantity` of a line in `@openprim/tax/calculator` and `/line-pricing`, of a `DocumentLineItem` in `@openprim/invoicing`, and of a line in `preparePurchase` and `PurchaseView` | `qty` |
  | `seller` of a `MarketplaceCatalogItem` | `vendor` |
  | `sellers` of `PurchaseSettlementFacts` | `vendors` |
  | `listAudit(db, { actor })` | `listAudit(db, { actorId })` |
  | `listAudit(db, { tenant })` | `listAudit(db, { tenantId })` |
  | `{ account, tenancy }` in `@openprim/entitlements` | `{ account, tenantId }` |
  | `<CartProvider initialCart>` | `<CartProvider initialData>` |
  | `<AuthProvider initialUser>` | `<AuthProvider initialData>` |
  | `onChange` of the editors in `@openprim/fields-react`, and of `<LanguageSwitcher>` | `onValueChange` |
  | `fetchImpl` in the options of `@openprim/mail`, `@openprim/marketing/brevo` and `stripeTax` | `fetch` |
  
  What TypeScript does not show, so search your code for it:
  
  - **`listAudit` with a filter that you build before the call,** such as `const filter = { tenant, limit }`. It throws until you write `tenantId` and `actorId`.
  - **`fetchImpl` in options that you build before the call.** It is not read any more, so the request goes out through the normal `fetch`. Look at your tests first.
  - **The clients of `@openprim/db` with the old options behind the new name.** `pglite({ dataDir })` and `d1(binding, { schema })` compile, but take the object for your tables. Write `pglite(undefined, { dataDir })` and `d1(binding, schema)`.
  - **The `field` of an error.** For a line without a right number of pieces it is `qty`, in `@openprim/tax` and in a marketplace purchase, and `line.qty` in `@openprim/invoicing/documents`.
  - **The `name` of an error.** `SellerSettlementError` is `VendorSettlementError`, and `SellerBindingError` is `VendorBindingError`. Every `code` is the same as before.
  - **A form with a mistake in it.** `defineForm` throws, so a file that has such a form does not load any more.
  - **JavaScript without types.** All words in the table above are ignored under their old name, or refused.
- f9a58df: - Undoing an import of fields refuses with `stale-plan` when a record of another type, a shared block or a kept version uses a group or block version that came with the import. The message names it.
  - On D1, undoing also takes back values with filled rows.
  - On Postgres, publishing and undoing an import take turns with saving values and changing definitions.
- 8c5ba5a: The npm page of each package now says what it is for in the words that people search for, and its README starts with that.
- Updated dependencies [2cbe0b6]
- Updated dependencies [fa8c2af]
- Updated dependencies [8695031]
- Updated dependencies [d306041]
- Updated dependencies [516809f]
- Updated dependencies [0ceb76b]
- Updated dependencies [85297d9]
- Updated dependencies [d46a863]
- Updated dependencies [ec20322]
- Updated dependencies [ed8b69f]
- Updated dependencies [6ec604a]
- Updated dependencies [064afb1]
- Updated dependencies [e09e69c]
- Updated dependencies [8d5772a]
- Updated dependencies [3d6782b]
- Updated dependencies [05b6517]
- Updated dependencies [7d1405f]
- Updated dependencies [468f53e]
- Updated dependencies [8141f96]
- Updated dependencies [5036e4d]
- Updated dependencies [382e670]
- Updated dependencies [8c5ba5a]
  - @openprim/util@0.6.0
  - @openprim/db@0.5.0

## 0.4.0

### Minor Changes

- 8e570ae: People who fill in fields with `readOnly: true` now need the capability `fields.editReadOnly`, and your own code passes `system: true` in the principal. Without that, some saves that worked in 0.3 are refused.
  
  `setOptionsValues`, `setBlockDocument`, `prepareSetBlockDocumentD1`, `restoreFieldsRevision` and `prepareRestoreFieldsRevisionD1` throw `FieldValidationError` when a read-only field would get another value. `field` names the place.
  
  - Leaving a read-only field out of a block or an options page would remove its value, so that is refused as well. Send the value that it has.
  - A new block or row can leave a read-only field empty, or give it the `defaultValue` of the field.
  - Going back to an older version is refused when a read-only field had another value then.
  - The current definition of a field group says which fields are read-only, also for a block that was saved with an older one.

## 0.3.0

### Minor Changes

- c4d5923: Importing content restores everything a file holds, and asks for the rights that making the same changes by hand needs.
  
  **What you have to do**
  
  - Pass `{ sanitize }` as the last argument to `resumeContentImport` and `prepareResumeContentImportD1`, the same function you give `createContentEntry`. Imported entries and versions are stored as clean HTML. Your calls still compile without it, and import text, but a body with HTML is refused.
  - When imported entries have a picture, pass `capabilities: { validateMediaRef }` along with `sanitize`, as you do for `createContentEntry`. A picture has an `id` and a `kind`, and the content type must support `featuredImage`.
  - Finish or roll back the imports that are under way before you update.
  - If you create the tables from `contentSchema` with Drizzle Kit, generate a migration. `content_entries`, `content_terms` and `content_revisions` have the column `host_session_id` now, which an import needs. Tables made with our own SQL already have it.
  - Give people who may read content before it is published the `editOwn` or `editOthers` capability of its type. `read` covers published entries. This applies to lists, counts, single reads and exports. An export with versions needs the right to edit each entry, as reading its versions does.
  - An import that changes field groups, blocks or options pages needs `manageDefinitions` for each of them, also when the file holds only versions of it, the `manageCapability` of each options page, and the `writeCapability` of a page whose values it writes. Put those capabilities on the principal of your import.
  - If you use `importContent` from `@openprim/content/migrate`, the actor needs `canManageTaxonomy` when the archive adds or changes categories or tags.
  
  **What else is new**
  
  - An export says which entries have a password, never the password itself. An entry whose password is not known where you import it comes back private. Set a password and make it public again. `importContent` lists such entries in `closed`, and a content import plan counts them in `counts.locked`. Files from earlier versions do not say which entries had a password, so check those entries after you import them.
  - `importContent` brings back categories and tags with their parents and every column of an entry, also from a file that was saved as JSON. Entries follow the content types and statuses as your site has them now. With `replace`, entries that stay keep their versions and their password, and when something cannot be restored, nothing is deleted.
  - A content import plan reports a conflict when an entry or term belongs to a content type or taxonomy outside the import, and when a changed type or status is used by entries that are not part of the import. When a changed status or term belongs to other content types too, the plan asks for the rights on those as well.
  - Starting an import on D1 works out the plan again and only accepts the same plan, as PostgreSQL already did. Planning and starting a large import take fewer than 50 statements each, the limit of one request on the free plan of Workers.
  - Publishing an import and changing a content type or status wait for each other on PostgreSQL. When a type or status changed after the import was staged, publishing is refused, as on D1.
  - Lists and counts show members-only entries to the people who may edit them, as reading one of them does.
  - `resolveContentTypes`, `resolveContentType`, `resolveContentStatuses`, `resolveContentStatus`, `readFlatContentEntries` and `readFlatFieldValues` accept a PostgreSQL client itself, not only a transaction.

### Patch Changes

- 37b7830: One place turns our errors into answers for your visitors:
  
  ```ts
  import { errorResponse } from '@openprim/util/errors'
  
  app.onError((error) => errorResponse(error, texts))
  ```
  
  - Every answer has the same shape: `{ error: { code, message, fields: [{ field, code, message }] } }`.
  - `texts` is your own list from code to text. Visitors never read our messages.
  - Each error that a visitor may know about has its status now. Everything else is a 500 without details.
  - `publicError(error)` gives you the code, the status and the fields if you write the answer yourself.
  
  Your own checks, such as `isOrderNotFoundError`, work as before.
- Updated dependencies [2458cf4]
- Updated dependencies [71f90fd]
- Updated dependencies [3eabd21]
- Updated dependencies [62d6097]
  - @openprim/db@0.4.0

## 0.2.5

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.

## 0.2.4

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/db@0.3.2

## 0.2.3

### Patch Changes

- Media addresses accept http, https and paths on your site. Link and URL fields without a list of schemes refuse addresses that a browser would run, and relative addresses have to stay on your site. Values stored earlier are not changed, so check existing links.

## 0.2.2

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/db@0.3.1

## 0.2.1

### Patch Changes

- 7b26efa: `previewFieldBlockChange` now validates a patched template before it issues an impact token, and accepts the host's code blocks as an optional fourth argument, `{ codeBlocks }`. Pass the same code blocks you pass to `applyFieldBlockChange`. Without them, a template that nests a code block not stored in `field_block_definitions` is rejected with a `validation` error ("block template references missing definition"), where earlier versions previewed it without validating the template.
- 8b79c03: Native Fields export lists each immutable group version once when a pinned clone source is also pinned directly by exported values, including a source group whose current definition was deleted, so the manifest parses on import. Import remapping reads and writes entity and relationship values in their stored `{ entityType, id }` shape; the host remapper still receives and returns `{ entityType, entityId }`.
- d84b507: Accept a host media metadata resolver when validating media fields in Block documents.
- 076106a: Preserve values from digest-pinned clone definitions during native export and import, including nested validation, reference mapping, and sensitive field redaction.
- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
  - @openprim/db@0.3.0

## 0.2.0

### Minor Changes

- 4b4b2a3: Export content and fields through a host-verified D1 read snapshot. Preserve the canonical version of exported field revisions.
- aaca991: Allow combined transfer hosts to map a field revision's parent to an authorized destination revision during import planning.
- b7546f9: Prepare a current block document and its scoped receipt for an atomic D1 batch with the host's linked content revision.
- 51daefd: Prepare guarded fields revision restores for a host-owned D1 batch. Restoring a revision also restores its current block-document state, including a previously absent document.
- e5e1e0e: Back up and purge a complete Field group corpus in native D1 and restore it with its original immutable history and autosave pins.
- ee5c15d: Migrate recursive field-group values and current document pins atomically on D1 while preserving immutable history and row identities.
- b099f9d: Prepare a native D1 restore for verified Options Page backups, including archived revisions and autosaves.
- 7b83c26: Expose a complete Options Page backup projection that preserves revision and autosave metadata.
- b054b1c: Add native D1 preview and guarded apply for compatible field-group edits while preserving the current values, historical revisions, and block documents.
- bfac888: Prepare field group creation, immutable history and the scoped receipt for a native D1 batch.
- a3ea69e: Support explicit retention and deactivation in native D1 field group changes.

### Patch Changes

- 298659b: Preserve canonical empty optional leaves when importing native entity and Options Page values on D1 and PostgreSQL.
- ce3b0fa: Make normalized field definitions reparseable when optional settings are omitted, while preserving canonical hashes and input validation.
- 2adbb70: Compact native D1 Fields publication and verify recursive node replacement without relying on cascade change counts.
- 36ea523: Compact native Fields corpus preflight and stage bounded definition groups within the D1 invocation budget.
- 2f3a805: Validate all own properties and bound arrays and strings before parsing immutable field definitions. Preserve canonical hashes for valid stored definitions.
- 387dd0e: Prepare native Block purge and restore against complete immutable backups of the selected document and revision corpus.
- 426a8d3: Deactivate native D1 Block definitions while retaining referenced documents and immutable versions under the reviewed retainUnknown strategy.
- d8b2cdf: Prepare native D1 Block creation with pinned template validation and immutable definition replay.
- e04f47c: Support native D1 Block definition mapping with guarded current and reusable document updates and preserved historical revisions.
- d19e8d3: Preview and prepare compatible native D1 Block changes while preserving affected documents and immutable revisions.
- 531f2b1: Prepare native D1 Options Page deactivation and audited purge using exact corpus evidence and immutable backup verification.
- d0edcc4: Prepare native D1 Options Page creation and updates with current authorization, hierarchy guards and immutable operation replay.
- c9b2eaf: Preserve existing Options Page update receipts and distinguish an explicit PostgreSQL field clear from an omitted patch field.
- 479fcef: Expose the current immutable Block revision and support published-only group reads. Render each existing Block at its saved revision, limit insertion to compatible bindings, and edit registered attributes through labeled controls.
- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/db@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.2.3

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.2.2

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

### 0.2.1

#### Patch Changes

- Updated dependencies [04866bc]
  - `db` (0.6.0)

### 0.2.0

#### Minor Changes

- f498d41: Add host-composable D1 prepared contributions for every staged content and fields import phase, pure post-publish corpus predictors, guarded optimistic-write assertions, and corrected parameterized D1 batch preparation.
- 8e51a00: Complete final field-definition lifecycle support with code/DB reconciliation, Options Pages, native Blocks, immutable revisions and autosaves, corpus-bound destructive changes, verified backup restore, and public runtime contracts.
- 6c1383f: Add bounded staged field import with resumable CAS publication and reverse, native export with explicit omissions, and deterministic machine-readable headless schemas.
- b781d60: Harden native D1 import planning, bind budgets, replay guards, and revision snapshot evidence.

#### Patch Changes

- c14c95f: Require staged imports to use the caller-provided UUID host session as the package import identity so host, content, and fields journals share one immutable session ID.
- d89b7e1: Add the complete field-family runtime with recursive stable-ID value codecs, location and conditional rule engines, relationship/media authorization hooks, formatted projections, typed custom descriptors, and bounded authoritative query contracts.
- Updated dependencies [f498d41]
  - `db` (0.5.0)

### 0.1.0

#### Minor Changes

- 1fd8651: Make the D1 atomicity capability truthful and stop advertising an interactive transaction the driver does not have.

  `db` — `createD1Client` no longer exposes a `transaction` member or `TransactionIdentity`, and is no longer assignable to `TransactionalDatabase`. Cloudflare D1 has no interactive transaction callback API, so the previous shape was a false claim that failed at runtime with `Failed query: begin`; D1 gets a typed atomic batch seam over exactly one real `binding.batch(...)` call instead. Genuinely transactional adapters (Postgres) keep the callback-minted transaction, exact identity semantics and rollback.

  The transaction handle splits in two: `Transaction<S>` is now the dialect-neutral mutation handle (`execute()` only), while the Postgres query-builder surface (`select`/`insert`/`update`/`delete`) lives on `PostgresTransaction<S>`. Callers that use query builders inside a transaction must type against `PostgresTransaction<S>`.

  `withTransactionIdentity` becomes public API. It was marked internal, yet every package's real-Postgres harness needs it to produce a value satisfying `TransactionalDatabase`, and three packages had resorted to importing it through a relative path into `db/src` — which breaks the moment these packages are consumed as published `dist`. Consumers that build their own driver client now have a supported way to brand it.

  Every downstream consumer is migrated: transaction parameters re-annotated, PG test harnesses branded through the public helper or rebuilt on the first-party adapters, and `PgliteTransactionalDatabase` now declares the `$client` the driver actually attaches.

  Two latent defects surfaced and are fixed, both the same shape — code reading one result shape through a cast that hid the mismatch from the compiler:

  - `content` — `taxonomy.ts` read `result.rows` behind an `as { rows?: unknown[] }` cast, so `isInSubtree` always returned false and the depth-cap query never matched. `moveTerm` would accept a parent inside its own subtree (creating a cycle) and allow a subtree past the depth cap, raising no error.
  - `affiliate` — `maturity-sweep.ts` cast every `execute()` result to `{ rows }`. Its opening probe short-circuits the sweep when empty, so on a handle returning the other shape the sweep silently promoted nothing and moved no money.

  Both now normalize both shapes rather than casting to one: `execute()` yields a plain row array inside a platform-wrapped transaction and the driver's `{ rows }` envelope on an unwrapped handle, and consuming code must tolerate either.

  Breaking at the seam, released as minor: these packages are pre-1.0.0 and stay 0.x until the deliberate public release.
- ee63372: Generate `uuid` and `createdAt`/`updatedAt` column defaults client-side so inserts work on SQLite/D1 as well as Postgres.

  `.defaultRandom()` and `.defaultNow()` declare a *database-side* default, and drizzle inlines that default's SQL into the INSERT. Under the SQLite dialect that emits `values (gen_random_uuid(), …, now())` — neither function exists in SQLite, so every insert into an affected table fails at runtime with `no such function`. This also prevented affected writes from recording audit entries on D1.

  The columns now use `$defaultFn` alone. `$defaultFn` binds the value as a parameter from the runtime, which both dialects accept.

  `.defaultRandom().$defaultFn(…)` does **not** work — the SQL default takes precedence and the function never runs. `i18n-content` carried that combination on `translationValue.id` and was still emitting `gen_random_uuid()`; it is corrected here.

  Hand-written DDL is unchanged, so Postgres columns keep their `DEFAULT gen_random_uuid()` / `DEFAULT now()` and any direct-SQL insert path behaves exactly as before. No package in this repo generates DDL from these schemas.

  One behavioral note at the seam: timestamps now come from the application clock rather than the database clock. Keyset pagination over `createdAt` assumes a monotonic clock, so a writer with backward clock skew can insert a row that sorts behind an already-served page boundary and is not returned by the listing.

#### Patch Changes

- d515db0: Add the recursive typed EAV migration floor with immutable field definitions, migration journals/checkpoints, stable node identity, and reversible D1/Postgres parity proof.
- Updated dependencies [1fd8651]
  - `db` (0.4.0)

### 0.0.1

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)
