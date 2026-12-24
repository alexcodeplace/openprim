---
"@openprim/content": minor
"@openprim/fields": minor
---

Content moves to another site together with its fields and blocks, with the same calls on Postgres and D1. Nobody sees any of it before `publishImport`, then everybody sees all of it, and `undoImport` takes it back.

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
