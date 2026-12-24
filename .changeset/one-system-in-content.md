---
"@openprim/content": minor
"@openprim/content-react": minor
---

Content has one system now, with the same calls on Postgres and on D1.

- `registerContentTypes(db, types)` tells the database about the content types in your code, once when the app starts.
- `createEntry`, `updateEntry`, `publish`, `trash` and the other calls check the rights of a person, keep the versions, refuse a save that came too late, do a repeated call once and save your own queries together with the change (`onChange`).
- `listEntries` has every filter, pages, totals and a search for words.
- `pushSchema(db)` creates the tables and adds what an older database misses.
- Everybody sees what visitors see. A right adds to that.
- When you change a content type, its entries follow at once.

**What you have to do:** run `pushSchema(db)`, register your types, and call `await moveOldContent(db, { types })` once, with all types of your code. After that, the entries of the version before this one can be read and changed again. No text of an entry changes, and no table loses anything.

- Until then, an entry whose type or status has no definition, such as `pending`, is not shown to anybody. When there are entries but no types at all, reading says so with an error.
- When older entries have a type that is neither in `types` nor registered, nothing is changed, and the error names all of these types. Add each of them and say whether visitors may see its entries: `{ key: 'news', name: 'News', public: true }` or `public: false`.
- `statuses` in its answer names the statuses that your code does not have, such as `pending`. Visitors do not see these entries, and people who may edit them do. To show them, pass a published status with this key in `statuses` of `registerContentTypes`, or give the entries the status `published`.
- Run it again when the last server with the version before this one has stopped. It can run any number of times.
- A key has small letters, digits, `-` and `_`, and starts with a letter. The error also names the types that can't be one, and `skipped` in the answer names such statuses. Give those entries another one, for example `UPDATE content_entries SET type = 'case-study' WHERE type = 'Case Study'`, and run it again.

Entries:

| Before | After |
|---|---|
| `put(db, input, actor, sanitize, { termIds })` for a new entry | `createEntry(db, actor, { ...input, termIds }, { sanitize })` |
| `put(db, { id, ...input }, actor, sanitize)` for a change | `updateEntry(db, actor, id, patch, { sanitize })`: only what is in `patch` changes |
| `setVisibility(db, id, visibility, actor)` | `updateEntry(db, actor, id, { visibility }, { sanitize })` |
| `publish(db, id, actor)`, `unpublish`, `trash`, `restore`, `remove` | `publish(db, actor, id)` and so on. They give the entry back, `remove` nothing |
| `schedule(db, id, at, actor)` | `schedule(db, actor, id, at)` |
| `promoteScheduled(db, now)`, `scheduledPromotionStatement(now)` | `publishDue(db, { now })`, up to 50 entries per call |
| `getBySlug(db, type, slug, viewer)` | `getEntry(db, actor, { type, slug })`, with `null` for a visitor |
| `getById(db, id, viewer)` | `getEntry(db, actor, { id })` |
| `list(db, { type, status, limit, offset }, viewer)` | `(await listEntries(db, actor, { types: [type], statuses: [status], limit, cursor })).items` |
| `listPage(tx, { page, pageSize }, ctx)` | `listEntries(db, actor, { page, limit, withTotal: true })`: `{ items, nextCursor, total }` |
| `count(tx, query, ctx)` | `listEntries(db, actor, { ...query, withTotal: true })` |
| `countByStatus(tx, query, ctx)` | `listEntries(db, actor, { ...query, withStatusCounts: true })` |
| `prepareContentListD1(db, query, ctx)` | `listEntries` |
| `createContentEntry(tx, input, principal, deps)`, `updateContentEntry(tx, id, { operationId, expectedUpdatedAt, patch }, principal, deps)` | `createEntry(db, actor, input, { sanitize, operationId })`, `updateEntry(db, actor, id, patch, { sanitize, version, operationId })` |
| `transitionContent(tx, id, { to, … }, principal, deps)` | `publish`, `schedule`, `unpublish`, or `setStatus(db, actor, id, status)` for a status of your own |
| `setContentDate` | `publish(db, actor, id, { at })` or `schedule(db, actor, id, at)` |
| `trashContent`, `restoreContent` | `trash`, `restore` |
| `preparePermanentContentDelete`, then `applyPermanentContentDelete` | `remove(db, actor, id)` |
| `changeContentPassword(tx, id, { operation: 'set', password }, principal, { passwords })` | `setEntryPassword(db, actor, id, password, { passwords })`, with `null` to take it away. Changing or taking away a password that is there needs `readProtected`, and so does an import that gives such an entry another type |
| `verifyContentPassword`, then `readProtectedContent` | `openEntry` |
| `listContentRevisions`, `getContentRevision`, `restoreContentRevision`, and `listRevisions`, `getRevision`, `restoreRevision` from `@openprim/content/revisions` | `listRevisions`, `getRevision`, `restoreRevision` from `@openprim/content`, with the actor second |
| `createContentAutosave(tx, id, { snapshot, parentRevisionId, operationId }, principal, deps)` | `createAutosave(db, actor, id, snapshot, { sanitize, parentRevisionId, operationId })`, also on D1. `parentRevisionId` can be left out |
| `getContentAutosave(tx, id, autosaveId, principal)` | `getAutosave(db, actor, id, autosaveId)`. Without `autosaveId` it gives the newest one, and `null` when there is none |
| `restoreContentAutosave` | `updateEntry(db, actor, id, autosave.snapshot, { sanitize, version })` |
| `createContentHeadlessRuntime({ principal, handlers })` | your routes call the functions above. `generateContentSchema` stays |

Who does it:

| Before | After |
|---|---|
| `{ id, canEditAny, canPublish, canViewMembers, canManageTaxonomy }` | `{ userId, capabilities }`. The rights are the ones in `capabilities` of each type, such as `post.publish`, and `content.members`, `content.manageTerms`, `content.export`, `content.import` |
| `assertCanModify`, `assertCanPublish`, `assertCanManageTaxonomy` | every call checks it |
| `ContentAuthzError`, `ContentNotFoundError`, `ContentConflictError`, `ContentValidationError`, `ContentSanitizationError` | `ContentLifecycleError` with `code`: `access-denied`, `not-found`, `conflict`, `validation`. Its `publicError` has the status to answer with |

Tables:

| Before | After |
|---|---|
| `contentEntriesBaseMigrationSql`, `contentVisibilityMigrationSql`, `contentRevisionsMigrationSql`, `contentTaxonomyMigrationSql`, `contentModelForwardMigrationSql(adapter)` | `pushSchema(db)`, or `contentMigrationSql(adapter)`, a list of statements for a new database |
| `contentModelReverseMigrationSql`, `planContentModelMigration`, `readFlatContentEntries`, `snapshotFlatContentCorpus`, `CONTENT_MODEL_MIGRATION_ID` | `moveOldContent(db, { types, statuses })` |
| `contentTaxonomyBackfillSql` from `@openprim/content/taxonomy/migrate` | gone. Run it with the version before this one if you still have the columns `category` and `tag` |
| `assertContentTransactionIdentity` | `assertTransactionIdentity` from `@openprim/db` |

Categories and tags, in `@openprim/content/taxonomy`:

| Before | After |
|---|---|
| `createTerm(db, input, actor)`, `updateTerm(db, id, patch, actor)`, `deleteTerm(db, id, actor)` | `createTerm(db, actor, input)`, `updateTerm(db, actor, id, patch)`, `deleteTerm(db, actor, id)` |
| `moveTerm(db, id, parentId, actor)` | `updateTerm(db, actor, id, { parentId })` |
| `assignTerms(db, entryId, termIds, actor)` | `updateEntry(db, actor, entryId, { termIds }, { sanitize })` |
| `termsForEntry(db, entryId)` | `entry.terms` |
| `validateTermIdsExist`, `replaceEntryTerms` | gone |

One file with everything, in `@openprim/content/migrate`, and feeds:

| Before | After |
|---|---|
| `exportContent(db, { actor })` | `exportContent(db, actor)` |
| `importContent(db, archive, { actor, mode, sanitize })` | `importContent(db, actor, archive, { mode, sanitize })` |
| `feedFrom(db, { type: 'post' }, format, meta)` | `feedFrom(db, { types: ['post'] }, format, meta)` |

No longer exported from `@openprim/content`:

| Before | After |
|---|---|
| `assertSanitize`, `normalizeContentInput`, `validateContentParent`, type `NormalizedContentInput` | `createEntry` and `updateEntry` check this themselves |
| `resolveContentStatus` | `resolveContentStatuses`, and find the one that you need |
| `decodeContentListQuery` | `listEntries` checks the query |
| `snapshotRevision` | `updateEntry` keeps a version of what was there |
| `predictPublishedContentImportCorpus`, `CONTENT_IMPORT_D1_STATEMENT_BUDGET` | `previewImport` of `@openprim/content/migrate` says whether a file fits |
| `ContentExportError`, `isContentExportError` | `ContentMigrateError` from `@openprim/content/migrate` |
| `isContentImportError` | `error instanceof ContentImportError`, from `@openprim/content/migrate` |
| `ContentHierarchyError`, `ContentRouteError`, `ContentHeadlessError`, `ContentStoreContractError`, their `is…` functions, and the types `ContentRouteErrorCode`, `ContentHeadlessErrorCode`, `ContentStoreErrorCode` | `error.name` and `error.code` |
| types `ContentInput`, `FinalContentEntry`, `FlatContentEntry` | `ContentWriteInput`, `ContentEntry`, `ContentEntry` |
| type `EntityRef` | `Pick<ContentEntry, 'id' \| 'slug' \| 'type'>` |
| types `ListQuery`, `StoreOpts`, `ContentCountByStatusQuery`, `ContentD1ListSnapshot` | `EntryQuery` |
| types `ContentPage`, `PreparedContentListD1` | `EntryList` |
| type `ContentRevisionPage` | `Awaited<ReturnType<typeof listRevisions>>` |
| type `ContentAction` | `ContentAuthorizationOperation` |
| types `ContentTransitionDependencies`, `ContentPermanentDeleteDependencies`, `ContentPasswordDependencies` | `EntryChangeOptions`, `ChangeOptions`, `EntryPasswordOptions` |
| types `ContentMigrationPhase`, `ContentMaterializedDefinition`, `ContentMigrationCorpusCheckpoint`, `ContentMigrationEntryProjection`, `ContentModelMigrationPlan`, `ContentFlatCorpusReader`, `ContentAdapterKind` | `moveOldContent` and its answer `MovedContent` |
| types `ContentEntryCompletionRow`, `NormalizedContentRegistryRecord`, `ContentDefinitionVersion` | `$inferSelect` of the tables `contentEntries`, `contentTypeDefinitions` and `contentDefinitionVersions` |
| types `ContentOperationContracts`, `ContentOperationInput`, `ContentOperationOutput`, `ContentOperationError`, `ContentOperationResult`, `ContentOperationHandlers`, `ContentHeadlessRuntime` | the types of the calls themselves, such as `Parameters<typeof updateEntry>`. `generateContentSchema` describes the operations |

In `@openprim/content-react`:

| Before | After |
|---|---|
| `ContentClient.put(input)` | `create(input)` and `update(id, patch, { version })` |
| `ContentClient.getBySlug`, `setVisibility` | gone. Visibility is part of the `patch` |
| `ContentClient.list(query)` gives a list | it gives `{ items, nextCursor }`, what `listEntries` returns |
| `publish`, `unpublish`, `trash`, `restore` of the client give `{ id, slug, type }` | they give the entry. `remove` gives nothing |
| `schedule(id, '2027-01-01T00:00:00Z')` | `schedule(id, new Date('2027-01-01T00:00:00Z'))` |
| `useContentList(client, { type: 'post' })`: `{ entries }` | `useContentList(client, { types: ['post'] })`: `{ items, nextCursor, total }` |
| `useContentEntry(…).setVisibility(visibility)`, `save()` without values | `save({ type, slug, title, body, visibility })`, with what should be saved |
| `import { ConsentBanner, useConsent, createLocalStorageConsentStorage } from '@openprim/content-react'` | `from '@openprim/content-react/consent'`, also for their types |
| types `ContentEntry`, `ContentStatus`, `ContentVisibility` from `@openprim/content-react` | from `@openprim/content` |

Calls that change an entry give it back without its text when it has a password and the actor has no `readProtected`, as a list does. `listRevisions`, `getRevision` and `getAutosave` leave the text out too and set `textHidden`; what somebody wrote themselves in an autosave they get back. `restoreRevision` works for them as well and gives the entry back without its text.

On D1 a new text can be about 1 MB long, and quotation marks count more than once. An entry that is longer already can be changed, shortened, published and deleted. Its versions can be restored.

`ContentEditorForm` saves the text only when it could show it: the text of an entry with a password stays as it is for an editor who may not read it.

A visitor is asked for consent again after 12 months, or after the `maxAgeMonths` you give to `ConsentBanner` or `useConsent`.
