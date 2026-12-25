# @openprim/content

## 0.6.3

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/db@0.5.5
  - @openprim/taxonomy@0.1.2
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
  - @openprim/taxonomy@0.1.1

## 0.6.0

### Minor Changes

- c4871ad: Cookie consent has moved: import from `@openprim/consent` instead of `@openprim/content/privacy` (`generatePrivacyPolicy` from `@openprim/consent/policy`), and from `@openprim/consent-react` instead of `@openprim/content-react/consent`.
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
- 6e65578: These packages no longer depend on other OpenPrim packages that they only took a type from, or didn't use at all:
  
  | Package | No longer depends on |
  |---|---|
  | `affiliate-react` | `affiliate`, `commerce-marketplace`, `ledger`, and with them the catalog, orders and stock packages |
  | `commerce-checkout` | `commerce-cart` |
  | `commerce-checkout-react` | `commerce-orders-react` |
  | `commerce-marketplace-react` | `ledger` |
  | `commerce-orders` | `tax` |
  | `content` | `search` |
  | `inventory` | `ledger` |
  | `notifications` | `mail` |
  
  `commerce-marketplace-react` still brings `ledger` along, through `commerce-marketplace`. The others no longer install what is in their row.
  
  If your app imports one of them, install it yourself, for example `npm install @openprim/mail`. They work together as before. The types have the same shape, and you can import them from the package that uses them: `AccountBalance` and the others from `affiliate-react`, `VendorBalance` from `commerce-marketplace-react/settlement`, `OrderTaxRate` from `commerce-orders/finance`, `ContentSearch` from `content`, and `EmailMessage` from `notifications/email`.
- db1d09c: Categories and tags are now in `@openprim/taxonomy`, so your products and customers can have them, too. `@openprim/content` installs that package and uses its tables. An entry still gets its terms with `termIds`, and they are saved together with it.
  
  Before you start the new version, move your terms with the SQL below. Until then your entries show none.
  
  | Before | After |
  | --- | --- |
  | `listTerms`, `createTerm`, `updateTerm`, `deleteTerm` and their errors from `@openprim/content/taxonomy` | the same names from `@openprim/taxonomy` |
  | `TermRef` from `@openprim/content` | `TermRef` from `@openprim/taxonomy` |
  | `contentTerms` and `contentEntryTerms` | `taxonomyTerms` and `taxonomyAssignments` from `@openprim/taxonomy/schema` |
  | the right `content.manageTerms` | `taxonomy.manage`. `startImport` asks for it, too, when the file has terms, and `importContent` when it adds or changes some |
  | the right `manageTerms` of a type, such as `post.manageTerms` | the same, to choose the terms of an entry |
  
  - Give `taxonomy.manage` to everybody who had `content.manageTerms`, and to those who import files with terms.
  - `pushSchema` creates the tables of `@openprim/taxonomy`, too. In your own migration files, put `taxonomyMigrationSql()` or `taxonomyD1Sql()` before the statements of `contentMigrationSql`. With Drizzle Kit, also export the tables of `@openprim/taxonomy/schema`.
  - Going back to a version of an entry works when one of its terms was deleted since. That term is left out. Until now it was refused.
  - Files that `exportContent` wrote before can still be imported. A new file has the terms of your entries and of the taxonomies that your content types name, and not those that only other records have.
  - `undoImport` leaves a term that came with the import when something else has it by now, such as a product, and the terms above it. Until now it took such a term off entries of other types.
  - If you delete rows of `content_entries` with SQL of your own, run `removeAssignments('content', ids)` from `@openprim/taxonomy/sql` before it. The tables don't do that for you any more. `remove` does.
  
  **Move your terms**
  
  1. Stop the old version, or let nobody write.
  2. Create the new tables: run `pushSchema`, or your migration.
  3. Run the SQL for your database. It moves the terms, says which entries have them, and empties the old tables. Terms of an import that isn't published stay hidden. If you also need `moveOldContent`, call it after this.
  4. Start the new version. When everything is there, drop the old tables: `DROP TABLE content_entry_terms; DROP TABLE content_terms;`
  
  With Drizzle Kit, the generated migration drops the old tables. Put this SQL into that file, after the new tables are created and before the old ones are dropped.
  
  You can run it again: the second time there is nothing left to move, so it changes nothing. When you have already made a new term with the same taxonomy, parent and slug as an old one, it stops with an error and changes nothing. Give one of the two another slug then. If `content_terms` has no column `host_session_id`, because it comes from a very old version, add it first: `ALTER TABLE content_terms ADD COLUMN host_session_id text;`
  
  ```sql
  -- Postgres: one statement, so all of it happens or nothing
  DO $$
  BEGIN
    LOCK TABLE content_terms, content_entry_terms IN EXCLUSIVE MODE;
    INSERT INTO taxonomy_terms (id, taxonomy, slug, name, parent_id, depth, import_id, pending, created_at)
      SELECT id, taxonomy, slug, name, parent_id, depth, host_session_id,
        host_session_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM content_import_journal AS transfer
          WHERE transfer.host_session_id = content_terms.host_session_id AND transfer.state = 'published'),
        created_at
      FROM content_terms
      ON CONFLICT (id) DO NOTHING;
    INSERT INTO taxonomy_assignments (entity_type, entity_id, term_id)
      SELECT 'content', CAST(entry_id AS text), term_id FROM content_entry_terms
      ON CONFLICT DO NOTHING;
    DELETE FROM content_entry_terms;
    UPDATE content_terms SET slug = CAST(id AS text), parent_id = NULL;
    DELETE FROM content_terms;
  END $$;
  ```
  
  For D1, put it into one migration file of Wrangler, or run its statements in one `batch`. Then all of it happens or nothing.
  
  ```sql
  -- D1
  INSERT INTO taxonomy_terms (id, taxonomy, slug, name, parent_id, depth, import_id, pending, created_at)
    SELECT id, taxonomy, slug, name, parent_id, depth, host_session_id,
      host_session_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM content_import_journal AS transfer
        WHERE transfer.host_session_id = content_terms.host_session_id AND transfer.state = 'published'),
      created_at
    FROM content_terms WHERE true
    ON CONFLICT (id) DO NOTHING;
  INSERT INTO taxonomy_assignments (entity_type, entity_id, term_id)
    SELECT 'content', entry_id, term_id FROM content_entry_terms WHERE true
    ON CONFLICT DO NOTHING;
  DELETE FROM content_entry_terms;
  UPDATE content_terms SET slug = id, parent_id = NULL;
  DELETE FROM content_terms;
  ```

### Patch Changes

- Updated dependencies [a6134be]
- Updated dependencies [db1d09c]
  - @openprim/util@0.7.0
  - @openprim/taxonomy@0.1.0
  - @openprim/db@0.5.2

## 0.5.1

### Patch Changes

- 3d87564: On D1, a change of an entry, a content type, a field group, a block or an options page takes up to 900 statements in one batch, with those of your `onChange` and of your own checks. It was 50, although D1 counts a batch as one query.
- 80f9591: Imports with `startImport`:
  
  - D1 takes much larger files. A site of a few hundred entries was the limit, and now it is about 10,000 entries, terms and versions together, each up to 1.95 MB. What an import compares, publishes and takes back needs a few statements for all rows instead of some for each. An import that you started before goes on.
  - Files with terms on several levels, or with versions of several entries, are published and undone whatever ids they have. Some of them were refused with `integrity`, or could not be undone.
  - Publishing on PostgreSQL writes many rows with each statement, so the site waits for a shorter time.
- cb415d5: On D1, an import of content types with a few hundred versions compares them much faster.
- 4734006: - When two entries or terms of a file would replace the same one, `previewImport` and `startImport` name both. That is so when one has its id and the other one its slug.
  - Publishing and undoing an import look at `readProtected` again when an entry that it replaces has a password.
  - `exportContent` with `fields` says what to do when there are more than 10,000 entries. The error is a `ContentMigrateError` with the code `too-large`.
- 7bc8aa1: `startImport` with `onConflict: 'replace'` and `importContent` ask for `readProtected` before they replace an entry that has a password here, as `saveEntry` does. `previewImport` lists the right with the others, and `importContent` names the entry in `conflicts`.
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
- Updated dependencies [c575a18]
- Updated dependencies [3d87564]
- Updated dependencies [3d87564]
- Updated dependencies [1850c39]
- Updated dependencies [7bc8aa1]
- Updated dependencies [338591b]
- Updated dependencies [c575a18]
- Updated dependencies [69bc953]
  - @openprim/fields@0.5.1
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
- 8695031: A change that takes more than one statement is saved as a whole: in a transaction on Postgres, in one batch on D1. A Postgres client that has no transactions is refused with a clear error, before anything is written.
  
  | Before | After |
  |---|---|
  | `drizzle(neon(url), { schema })` from `drizzle-orm/neon-http`, for changes in `@openprim/comments` and `@openprim/menus` | `neon(url, schema)` from `@openprim/db/neon` |
  | the same for changes in `@openprim/content` and `@openprim/fields`, for `deleteSubmission` with `onChange`, and for the default language in `@openprim/i18n-content` | the same |
  
  The versions and autosaves of an entry, and previews and backups of field definitions, need such a client for reading too. All other reading works without transactions.
  
  `importContent` with `mode: 'merge'` still saves entry by entry, so that a long import does not hold up others. When it stops halfway, run it again.
  
  Any other Drizzle client works as it is, or through `fromDrizzle(client)` from `@openprim/db`. Update these packages and `@openprim/db` together.
- 6689bde: The content screens come with their route and their client:
  
  - `handleContent(request, { db, origin, actor, sanitize })` from `@openprim/content/http` lists, saves, publishes, schedules and deletes entries, with the same rights as the functions of these names. A change from another website is refused, and so is an answer in the browser that is not from this route.
  - `httpContent('/api/admin/content')` from `@openprim/content-react` is the `client` for the list, the hooks and the form. Dates arrive as dates. A client of your own works as before.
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
- 6783b0f: The calls that create and change content types and statuses work the same on Postgres and on D1. Each one saves everything itself, in a transaction or in one D1 batch, and starts again when something changed in between. Inside a transaction of yours, pass that transaction.
  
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
  | `effects: { audit: { record(tx, event) }, outbox: { enqueue(tx, event) } }` | `onChange: (event) => [sql\`…\`]` |
  | `authorize(db, actor, key)` for D1, which gives `{ policyVersion, items }` | `authorization.assert(db, actor, action, key)`, which gives `{ policyVersion }`. What it reads with this `db` is checked again by itself |
  | `prepareAudit(db, event)`, `prepareOutbox(db, event)` | `onChange` |
  | `event.principalId` of a change or an import | `event.userId` |
  | types `ContentDefinitionEffects`, `ContentDefinitionAudit`, `ContentDefinitionOutbox`, `ContentImportLifecycleEffects` | `OnDefinitionChange`, `OnContentImportChange` |
  | types `ContentDefinitionD1CreationDependencies`, `ContentTypeD1Dependencies`, `ContentStatusD1Dependencies`, `ContentBackupRestoreD1Dependencies`, `ContentCodeReconciliationD1Dependencies` | `DefinitionChangeOptions` |
  
  `previewContentCodeReconciliation` and `applyContentCodeReconciliation` ask your `authorization` for each type that changes, with its key, on both databases.
  
  `resolveContentTypes` and `resolveContentStatuses` leave out what an unfinished import brought in.
- 90151cc: There is one `exportContent`, in `@openprim/content/migrate`, for Postgres and D1. Its file has the entries with their terms, and now also the types and statuses, and the versions when you ask for them. `importContent` takes this file and every earlier archive. `startImport` takes it too, and the files of the `exportContent` that was in `@openprim/content`.
  
  | Before | After |
  | --- | --- |
  | `exportContent(tx, actor, { typeKeys, includeRevisions, limits }, { audit })` from `@openprim/content` | `exportContent(db, actor, { types, revisions })` from `@openprim/content/migrate` |
  | `exportContentD1(db, actor, { typeKeys, includeRevisions, limits })` | the same `exportContent(db, actor, { types, revisions })` |
  | `overrideCanExport: { reason, operationId }` and `audit`, for a type with `canExport: false` | the right `manageType` of that type. Write down who exported in your own route |
  | the right `read` of the types and entries | the right `content.export` |
  | `exportContent(db, actor)` from `@openprim/content/migrate`, with the right `content.export` | also `readProtected` of each type that has entries with a password. When it is missing, it throws and names the types. `system` can do everything |
  | `exportContent(db, actor, { includeSettings: true })`, which gave `settings: {}` | leave it out, and take your settings from `@openprim/content/settings` |
  | `ContentExportError` | `ContentMigrateError`, which now has a `code` (`invalid`, `forbidden` or `changed`) and a `publicError` |
  | `bundle.generatedAt`, `bundle.taxonomies` and `termIds` of an entry in the file | `exportedAt`, `terms` and the `terms` of an entry |
  
  `types` with a name that does not exist, or with nothing in it, is an error. With `fields`, the fields and blocks of the entries are in the file, too.
  
  Gone without a replacement: the types `ContentExportSelection`, `ContentExportSnapshotReader`, `ContentExportOverride`, `ContentExportAudit` and `ContentExportErrorCode`, and the answers `CONTENT_EXPORT_INVALID` and `CONTENT_EXPORT_TOO_BIG`.
- b26126a: Content has one search, on Postgres and on D1. It finds the entries that this person may read and that have all of the words, the best match first, with the words marked.
  
  | Before | After |
  |---|---|
  | `contentSearchMigrationSql(table, config)`, `contentFts5MigrationSql` from `@openprim/content/search-sqlite` | `await pushSearch(db, { language })`, or `contentSearchSql(adapter, { language })`, a list of statements |
  | `createContentSearchProvider({ textSearchConfig })` on Postgres, `createContentSqliteSearchProvider()` from `@openprim/content/search-sqlite` on D1 | `createContentSearch({ types, language })` on both |
  | `searchEntities({ content }, { query, ctx: { db, viewer } })` | `searchEntities({ content }, { query, ctx: { db, actor } })`, with `actor: null` for a visitor |
  | `createContentPostgresSearchAdapter()` in `capabilities.search` of a list | `listEntries(db, actor, { search: 'some words' })` |
  | type `ContentSearchCtx` from `@openprim/content/search-sqlite`: `{ db, viewer }` | from `@openprim/content`: `{ db, actor }` |
  | type `ContentSearchAdapter` | gone |
  
  Run `pushSearch(db)` once. An index from before stays as it is and keeps working.
- b26126a: Content has one system now, with the same calls on Postgres and on D1.
  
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
- 617d05d: Going back to a version works for everybody who may change the record, also when it has read-only fields. Without the right `fields.editReadOnly`, `restoreFieldsRevision` keeps today's value of every read-only field instead of throwing `is read-only`. That includes the blocks and rows that are still there. In a block or row that was gone, the field gets its `defaultValue`, or nothing. With the right, everything comes back as it was.
  
  - The answer has `kept`, the names of the read-only fields that differ from the version, for example `['sale.price']`, so your page can say so. `restoreRevision` of `httpFields` gives it too, and so does `restoreEntryVersion` of `@openprim/content/fields` when there are any.
  - `setOptionsValues` keeps the fields that you leave out, so a read-only field can be left out there. In a block, send back the value that you read.
  - `setValues`, `saveBlocks`, `handleFields` and `saveEntry` have the same rule for read-only fields as `setBlockDocument` and `setOptionsValues`.
  - `BlockDocumentEditor` starts a new block with the `defaultValue` of its fields, also of the read-only ones.
  
  A page can have an old and a new version of the same block or field group. Each block is checked with its own version, and `BlockDocumentEditor` always offers the newest one. `definitionVersions` of a block document names the newest version that it has.
  
  What is too large for D1 throws `too-large` (`FIELDS_TOO_BIG`, 413) in backups and changes of definitions, too.
  
  **What you have to do:** show `kept` where people go back to a version. Your own code passes `system` from `@openprim/util/actor` as the actor to change read-only fields.
- 60cee13: Site settings work on D1. `pushSchema(db)` from `@openprim/content/settings` creates the table on both databases, and `settingsD1Sql()` gives the statement for a migration file.
  
  | Before | After |
  |---|---|
  | `settingsTableSql(table)`, `createDbSettingsStore(db, { table })` | `settingsTableSql()`, `dbSettings(db)`. The table is always `settings_kv`, as it was in every query |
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
- d59394c: What an unfinished import brought in stays hidden by itself, in every call that reads content types, statuses, field groups, blocks and options pages.
  
  | Before | After |
  |---|---|
  | `resolveFieldGroups(db, { publishedOnly: true })` | `resolveFieldGroups(db)` |
  | `resolveFieldDefinitionVersion(db, key, revision, { publishedOnly: true })` | `resolveFieldDefinitionVersion(db, key, revision)` |
  | your own condition on `host_session_id` | nothing |
  
  Publishing or reversing an import looks once more whether entries of other content types have a status that the import changes, and then changes nothing and says so. For such a status, the plan asks for the rights on every type whose entries can have it, also a type without `statusKeys`. Reversing an import on D1 puts back everything that it replaced: content types, statuses, entries with their pictures, and versions.
  
  `publicError` from `@openprim/util` knows more errors: changes of content types and field groups that are wrong or out of date, imports and exports that are refused, wrong settings, and an unknown language or field in `@openprim/i18n-content`.

### Patch Changes

- 8c5ba5a: The npm page of each package now says what it is for in the words that people search for, and its README starts with that.
- Updated dependencies [2cbe0b6]
- Updated dependencies [6eb9998]
- Updated dependencies [67302c1]
- Updated dependencies [fa8c2af]
- Updated dependencies [8695031]
- Updated dependencies [6689bde]
- Updated dependencies [d306041]
- Updated dependencies [87e0272]
- Updated dependencies [516809f]
- Updated dependencies [0ceb76b]
- Updated dependencies [3d6782b]
- Updated dependencies [85297d9]
- Updated dependencies [d46a863]
- Updated dependencies [ff71a31]
- Updated dependencies [ec20322]
- Updated dependencies [d922dbc]
- Updated dependencies [ed8b69f]
- Updated dependencies [6ec604a]
- Updated dependencies [581d293]
- Updated dependencies [a0b3783]
- Updated dependencies [064afb1]
- Updated dependencies [e09e69c]
- Updated dependencies [8d5772a]
- Updated dependencies [617d05d]
- Updated dependencies [3d6782b]
- Updated dependencies [1f89263]
- Updated dependencies [5a733ea]
- Updated dependencies [7a45b5d]
- Updated dependencies [05b6517]
- Updated dependencies [7d1405f]
- Updated dependencies [468f53e]
- Updated dependencies [e11398f]
- Updated dependencies [f9a58df]
- Updated dependencies [d59394c]
- Updated dependencies [8141f96]
- Updated dependencies [5036e4d]
- Updated dependencies [382e670]
- Updated dependencies [8c5ba5a]
  - @openprim/util@0.6.0
  - @openprim/db@0.5.0
  - @openprim/fields@0.5.0
  - @openprim/search@0.1.6

## 0.4.0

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
- cab5e36: Define a content type in one line. The labels, the names of the rights and the switches follow from it, and you can set each of them yourself:
  
  ```ts
  const article = defineContentType({ key: 'article', name: 'Article', plural: 'Articles', public: true })
  const statuses = defaultContentStatuses() // draft, scheduled, published, trashed
  ```
  
  - `public` has no default, because it decides who can see something. Nobody has the rights, such as `article.create`, until you give them. Visitors need `article.read` to see published entries.
  - `templates` and `outbox` are optional in everything you pass to the writes, for entries, definitions and imports. The functions for D1 still ask for `prepareEffects` or `prepareOutbox`.
  - `slugFrom(title)` makes the last part of an address from a title. It keeps the letters of every script, and `put` takes only a-z, 0-9 and "-".

### Patch Changes

- Updated dependencies [2458cf4]
- Updated dependencies [71f90fd]
- Updated dependencies [3eabd21]
- Updated dependencies [62d6097]
  - @openprim/db@0.4.0
  - @openprim/search@0.1.5

## 0.3.1

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
- Updated dependencies [c826ae4]
- Updated dependencies [c8558d1]
  - @openprim/db@0.3.2
  - @openprim/search@0.1.4

## 0.3.0

### Minor Changes

- Protected and members-only entries stay private in lists, older read functions, search and exports.
  
  - Protected entries have an empty `body` in lists. Load an entry before you edit it, and do not save the listed body.
  - Members-only entries need a member, a system actor or edit rights.
  - Search and the older read functions use the `content_password_credentials` table.
  - Search snippets are escaped HTML.

## 0.2.2

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/db@0.3.1
  - @openprim/search@0.1.3

## 0.2.1

### Patch Changes

- 404cf6c: Add `scheduledPromotionStatement(now, dialect, eligible)` for hosts that need to validate additional publication policy before due entries go live. It returns an update that callers can execute in a PostgreSQL transaction or include in a native D1 batch. The trusted host predicate is applied in the same statement as the scheduled status and due-time checks, and is required at runtime: a missing or non-SQL predicate, or a dialect other than `postgres` or `sqlite`, throws `ContentValidationError` before any statement is built. Promotion preserves the scheduled publication date and returns the changed entry IDs, slugs, and types. The existing `promoteScheduled` operation retains its current contract.
- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
  - @openprim/db@0.3.0
  - @openprim/search@0.1.2

## 0.2.0

### Minor Changes

- 4b4b2a3: Export content and fields through a host-verified D1 read snapshot. Preserve the canonical version of exported field revisions.
- ab9a1c5: Add the `@openprim/content/schema` subpath, which exports `contentSchema`, its tables and the `ContentSchema` type on their own, so hosts (and drizzle-kit configs) can import the schema without loading the whole package barrel. The barrel still exports them.
- 0483c62: Add native D1 Content backup preview and atomic restore with current scoped authority, an immutable receipt, and compact typed entry updates.
- 60637af: Prepare scoped content type migrations and verified Content-owned feature purges for atomic D1 execution.
- 0d4615e: Add prepared D1 content creation with canonical validation, parent and registry fences, atomic host effects, and authorized replay. Callback creation also checks current parent and replay read authority.
- 97740ad: Prepare native D1 content type and status creation with scoped replay, current host authority, immutable definition history, and atomic audit and outbox effects.
- 7f8a89e: Prepare authorized content revision restores and their undo parent revision for a host-owned D1 batch.
- ec3462a: Prepare authorized content status previews, changes and exact replays for native D1 batches.
- 914c3b5: Prepare compatible content type previews and changes for native D1 with exact scoped impact, receipt and authorization evidence and atomic revision, audit and outbox writes.
- 50d7745: Prepare authorized updates, editorial dates, status changes, trash, and restore commands for a host-owned native D1 batch. Apply canonical validation, optimistic versions, revisions, and replay receipts with host-supplied effects. PostgreSQL can edit an explicitly enabled editorial date while retaining the independent optimistic version.
- 4b1cd71: Prepare counted content pages and guarded permanent hierarchy deletes for one native Cloudflare D1 batch. Counted pages share the canonical authorization predicate and include term projections and status counts. Permanent deletes compose host effects, reparenting, tombstones, and replay receipts atomically. Taxonomy filters use SQL valid on both PostgreSQL and SQLite.

### Patch Changes

- e118e71: Prepare atomic D1 code reconciliation for Content type and status registries with guarded preview, migration, audit, and replay.
- d5369d2: Use one native D1 resume assertion for the semantic corpus and exact definition before-images when both fit.
- 47da44e: Reduce native D1 publication statements for term and entry replacements whose full results are already verified by the exact corpus guard.
- b1d6eee: Compact the exact D1 corpus guards for native Content imports and reversals so installed editorial registries can fit within the invocation budget.
- 5ac8095: Pin reviewed Content code deployment status mappings to the prospective immutable revisions and prevent mapping cascades in callback transactions.
- 3042f9c: Reuse guarded definition evidence during D1 import resume to keep installed status histories within the invocation budget.
- af9eac0: Keep the Content registry, route compiler, and headless schema bundle free of unused lifecycle planners and the import journal.
- 92cdaf0: Validate and fence the prospective hierarchy before restoring backed Content parent links.
- 219b53d: Support reviewed cross-type reassignment during database Content type deletion. Bind destination authority, immutable definition pins, hierarchy, routes, terms, and injected compatibility evidence before applying the move in one native D1 batch or the adopter's PostgreSQL transaction.
- c09bf34: Hold PostgreSQL hierarchy row locks through Content backup restore and callback parent validation.
- a4d2631: Keep D1 content queries within the bind budget for large type and status registries. Preserve the resolved definition revision and per-type visibility checks in the shared authorization predicate.
- 8013085: Advance the optimistic content version after setting or clearing a password, including when the current version equals or exceeds the system clock.
- 46ea767: Read the native D1 publication journal and receipt together after authorization while preserving exact replay evidence.
- a92289a: Every export of these packages now also has a `"default"` condition pointing at the same ESM file as `"import"`. CommonJS-based loaders, such as the one drizzle-kit uses to read schema files, can now resolve them (with only `"import"` they failed with `ERR_PACKAGE_PATH_NOT_EXPORTED`). ESM consumers are unaffected.
- d178fd2: Restore revisions on content types with optional features disabled and preserve their dormant stored values on PostgreSQL and D1.
- ec1a59c: Preserve canonical protection-state metadata in native content revision transfer and continue rejecting password credentials.
- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/db@0.2.0
  - @openprim/search@0.1.1

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.5.5

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)
  - `search` (0.0.12)

### 0.5.4

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)
  - `search` (0.0.11)

### 0.5.3

#### Patch Changes

- `db` (0.6.1)
  - `search` (0.0.10)

### 0.5.2

#### Patch Changes

- Updated dependencies [04866bc]
  - `db` (0.6.0)
  - `search` (0.0.9)

### 0.5.1

#### Patch Changes

- `db` (0.5.1)
  - `search` (0.0.8)

### 0.5.0

#### Minor Changes

- f498d41: Add host-composable D1 prepared contributions for every staged content and fields import phase, pure post-publish corpus predictors, guarded optimistic-write assertions, and corrected parameterized D1 batch preparation.
- 54aec29: Add bounded native content export and staged import with resumable journal CAS, atomic publication/rollback, and corpus-bound published reverse.

#### Patch Changes

- c073e71: Add normalized content type/status registries with code-wins reconciliation, immutable definition revisions, corpus-bound destructive lifecycle plans, verified purge backups, replay-safe operations, and D1/Postgres parity coverage.
- 4db49a7: Add the registry-aware content entry lifecycle with feature-gated writes, capability-derived authorization, hierarchy-safe permanent deletion, versioned status transitions, protected credential proofs, full revisions/autosaves, deterministic receipts, and transactional outbox hooks.
- c14c95f: Require staged imports to use the caller-provided UUID host session as the package import identity so host, content, and fields journals share one immutable session ID.
- c66998c: Add canonical counted content queries with SQL authorization and authoritative search composition, framework-neutral route/template resolution, and actor-independent typed headless schema/runtime contracts.
- b781d60: Harden native D1 import planning, bind budgets, replay guards, and revision snapshot evidence.
- Updated dependencies [f498d41]
  - `db` (0.5.0)
  - `search` (0.0.7)

### 0.4.0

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

- a9f50dc: Add the lossless content-model migration floor with immutable type/status definitions, migration journals/checkpoints, final entry completion fields, and reversible D1/Postgres parity proof.
- b7c7f97: Keep content-revision inserts portable across Postgres and SQLite/D1 by generating the default empty `termIds` value client-side instead of emitting a Postgres-only `::jsonb` SQL default. For D1, callers supply monotonic revision sequence allocation through SQLite `AUTOINCREMENT` while the package retains its existing numeric revision cursor contract.
- Updated dependencies [1fd8651]
  - `db` (0.4.0)
  - `search` (0.0.6)

### 0.3.3

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)
  - `search` (0.0.5)

### 0.3.2

#### Patch Changes

- `db` (0.2.2)
- `search` (0.0.4)

### 0.3.1

#### Patch Changes

- `db` (0.2.1)
- `search` (0.0.3)

### 0.3.0

#### Minor Changes

- a24b674: U4 hierarchical taxonomy — relational `content_terms` (self-FK parent, stored depth, COALESCE sibling-slug uniqueness) + `content_entry_terms` M:N join, replacing the flat jsonb `category`/`tag` columns on `content_entries` and `content_revisions` (revisions now snapshot `term_ids`).

  BREAKING (pre-1.0.0, no compat tax): `ContentEntry.taxonomy.{category,tag}` → `ContentEntry.terms: TermRef[]`; `ContentInput.taxonomy` → `ContentInput.termIds?: string[]`; `list()` `{category,tag}` filter → `{term, includeDescendants}`. New `./taxonomy` + `./taxonomy/migrate` subpaths: createTerm/updateTerm/moveTerm/deleteTerm/listTerms/assignTerms/termsForEntry, MAX_TERM_DEPTH=6, typed errors (TermConflict/TermCycle/TermHasChildren/TermNotFound/TermValidation), `contentTaxonomyMigrationSql`/`contentTaxonomyBackfillSql`.

  `moveTerm` requires a `TransactionalDatabase` (per-taxonomy advisory lock serializes concurrent reparents to prevent cycles) and is unavailable on `neon-http`; all other term ops run on `Querier`.

- 4ff8dca: Content revisions subpath (`content/revisions`): append-only per-entry snapshot history with `snapshotRevision`, `listRevisions`, `getRevision`, `restoreRevision`, and `contentRevisionsMigrationSql`. FK cascade purges revisions on permanent delete.
- ba342c2: Add content full-text search provider (`createContentSearchProvider`), FTS migration SQL (`contentSearchMigrationSql`), and `ContentSearchCtx` for `search` registry wiring.
- be159e4: content: trash/remove now require `canPublish` to take a LIVE (published/scheduled) entry offline — closes the take-offline bypass of `unpublish`'s authz. Non-live (draft/trashed) entries unchanged (canModify only). restore unchanged.

### 0.2.0

#### Minor Changes

- e6db44b: Lifecycle axis: `promoteScheduled` runner (promote due scheduled entries — fixes scheduled posts never publishing) + `trash`/`restore` soft-delete (`'trashed'` status, excluded from default `list`). Zero-DDL.

### 0.1.0

#### Minor Changes

- d323ab5: Add the visibility/access read-authz axis (`public` | `private` | `members`) enforced in SQL at the store seam.

  **BREAKING (0.x minor convention):** `list` and `getBySlug` gain an optional `viewer?: Actor | null` parameter before `opts`. Anonymous/missing viewers now see only `status='published' AND visibility='public'` — admin draft lists must pass a `canEditAny` viewer. `ContentEntry` gains `visibility`. New exports: `setVisibility`, `contentVisibilityMigrationSql`, `ContentVisibility` type. `Actor` gains optional `canViewMembers`.

- 5cd9136: W2 capability extensions — three new subpaths on `content`:

  - `./settings` — typed KV site-options store (`createDbSettingsStore`, `settingsTableSql`, `SETTINGS_KEYS`, `SettingsValidationError`, `settingsSchema`). Prototype-pollution floor: rejects `__proto__`/`constructor`/`prototype` keys; null-proto result objects; 256-char key cap; parse-tolerant reads.
  - `./privacy` — consent parser + policy generator (`parseConsent`, `generatePrivacyPolicy`, `defaultConsent`). `parseConsent` forces `categories.necessary:true` even when the attacker-controlled blob sets it false (trust boundary).
  - `./migrate` — backup-restore data half (`exportContent`, `importContent`, `ContentArchive`, `ContentMigrateError`). **Admin-gated AT THE SEAM:** export requires `actor.canEditAny` (fail-closed full dump — info-disclosure floor); import requires `actor.canEditAny && actor.canPublish` (writes published state — closes force-publish-via-restore escalation). Restore validates + sanitizes each entry (XSS floor); `replace` mode requires a `TransactionalDatabase` (atomic delete+insert — data-loss floor); status-literal + UUID-id validation; DoS caps; generic error messages (no driver-error leak).

  - `getById(db, id, viewer?, opts?)` — new core read primitive (peer of `getBySlug`, keyed on the stable `content_entries.id` PK). Applies the IDENTICAL `visibilityPredicate(viewer)` in SQL → admin loads any status/visibility; a non-permitted viewer gets `null` with no existence oracle (read-authz info-disclosure floor, enforced in-store).

  Additive: `'read'` added to the `ContentAction` union (for the export authz error). No change to existing exports.

#### Patch Changes

- Updated dependencies [f895518]
  - `db` (0.2.0)
