# @openprim/content-react

## 0.4.3

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/content@0.6.3
  - @openprim/ui-editor@0.2.1
  - @openprim/util@0.8.2

## 0.4.2

### Patch Changes

- b75524c: The README links to a guide on openprim.net that shows the package in a small app.
- Updated dependencies [b75524c]
  - @openprim/content@0.6.2
  - @openprim/util@0.8.1

## 0.4.1

### Patch Changes

- Updated dependencies [82d904d]
  - @openprim/util@0.8.0
  - @openprim/content@0.6.1

## 0.4.0

### Minor Changes

- c4871ad: Cookie consent has moved: import from `@openprim/consent` instead of `@openprim/content/privacy` (`generatePrivacyPolicy` from `@openprim/consent/policy`), and from `@openprim/consent-react` instead of `@openprim/content-react/consent`.

### Patch Changes

- Updated dependencies [c4871ad]
- Updated dependencies [db1d09c]
- Updated dependencies [6e65578]
- Updated dependencies [a6134be]
- Updated dependencies [db1d09c]
  - @openprim/content@0.6.0
  - @openprim/util@0.7.0

## 0.3.0

### Minor Changes

- 6689bde: The content screens come with their route and their client:
  
  - `handleContent(request, { db, origin, actor, sanitize })` from `@openprim/content/http` lists, saves, publishes, schedules and deletes entries, with the same rights as the functions of these names. A change from another website is refused, and so is an answer in the browser that is not from this route.
  - `httpContent('/api/admin/content')` from `@openprim/content-react` is the `client` for the list, the hooks and the form. Dates arrive as dates. A client of your own works as before.
- d8b6d6a: `useContentList` loads the next page: `const { items, hasMore, loadMore } = useContentList(client, { types: ['post'] })`. It takes the first page from your server as `initialData`, and what it gives back fits into `QueryBoundary` and `DataTable` of `@openprim/ui-primitives`.
  
  | Before | After |
  |---|---|
  | `const { nextCursor } = useContentList(client, query)` | `hasMore` and `loadMore()`, which adds the next page to `items` |
  | `useContentList(client, { ...query, cursor: nextCursor })` for the next page | `loadMore()`. `cursor` and `page` in the query still say where the list starts |
  | the old entries stay while another `query` loads | they go at once. `useContentList(client, query, { keepData: true })` keeps them while the new ones load |
  | `publish`, `unpublish`, `schedule`, `trash` and `restore` of `useContentEntry` give `{ id, slug, type }` | they give the entry, and `entry` shows it at once |
  | `schedule('2027-01-01T00:00:00Z')` of `useContentEntry` | `schedule(new Date('2027-01-01T00:00:00Z'))` |
  | `ContentEditorForm` with `entry={null}` creates an entry with every save | the first save creates it, and the next ones change it. For another new one, give the form a new `key` |
  | `const { loading } = useContentEntry(client, entry)` | `const { pending } = useContentEntry(client, entry)` |
  
  - `total` and `statusCounts` are as before, and are counted once and not with every page.
  - An error shows up once: in `error` when your screen uses it, and nobody has to catch it then. Otherwise the call throws it to your `Button` or `Form`, and to the browser when nobody waits.
  - **Make the client once,** outside your components or with `useMemo`. Another client starts again and shows nothing of the one before, so a hook that loads ends in an error that says so when the client is new in every render. If somebody else can sign in without a new page, give the screen the user as its `key`.
  - The calls of `useContentEntry` run one after the other, and their answers stay with the entry that they were made for.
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

### Patch Changes

- a30a64d: One package to install, one place to import from, and one line of styles.
  
  `npm install @openprim/ui-primitives` brings Radix, the calendar and the list library along. Everything comes from the main path, and your bundler takes only what you use. The text editors live together in `@openprim/ui-editor`, and the Astryx components have a package of their own, `@openprim/ui-astryx`.
  
  | Before | After |
  |---|---|
  | `import { Button } from '@openprim/ui-primitives/radix'` | `import { Button } from '@openprim/ui-primitives'` |
  | `import { Button } from '@openprim/ui-primitives/Button'`, and the same for every other component | `import { Button } from '@openprim/ui-primitives'` |
  | `import { cn, surface } from '@openprim/ui-primitives/cva'` | `import { cn, surface } from '@openprim/ui-primitives'` |
  | `import { DirectionProvider, useDirection } from '@openprim/ui-primitives/direction'` | `import { DirectionProvider, useDirection } from '@openprim/ui-primitives'` |
  | `import { VirtualList } from '@openprim/ui-primitives/virtual'` | `import { VirtualList } from '@openprim/ui-primitives'` |
  | `import { EditorWidget, isEditorWidgetError } from '@openprim/ui-primitives/editor-widget'`, and its types | the same names from `@openprim/ui-editor` |
  | `<EditorWidget onChange={setHtml} ariaLabel="Body" ariaDescribedBy="hint" />` | `<EditorWidget onValueChange={setHtml} aria-label="Body" aria-describedby="hint" />` |
  | `<RichTextEditor onChange={setHtml} aria-label="Body" />` | `<RichTextEditor onValueChange={setHtml} aria-label="Body" />` |
  | `import { Selector } from '@openprim/ui-primitives/astryx'` | `import { Selector } from '@openprim/ui-astryx'`, after `npm install @openprim/ui-astryx` |
  | `import { installAnchorPositioningFallback } from '@openprim/ui-primitives/astryx/positioning'` | `import { installAnchorPositioningFallback } from '@openprim/ui-astryx'` |
  | `anchorPositioningSupport` and its types from `@openprim/ui-primitives/astryx/positioning` | the same names from `@openprim/ui-astryx` |
  | `labelIdOf(id)` from `/Field` | `useFieldControl()?.labelId` |
  | `FieldContext` and the type `FieldControlState` from `/Field` | `Field` gives the values and `useFieldControl()` reads them. The type is `NonNullable<ReturnType<typeof useFieldControl>>` |
  | the types `ToastTone` and `ToastVariantProps` from `/Toast` | `NonNullable<ToastOptions['tone']>` from `@openprim/ui-primitives` |
  | the type `TabsTriggerWithBadgeProps` from `/Tabs` | `ComponentProps<typeof TabsTriggerWithBadge>`, with `ComponentProps` from `react` |
  | `npm install @openprim/ui-primitives react-day-picker @radix-ui/react-select …` | `npm install @openprim/ui-primitives`. Remove the `@radix-ui/*` packages, `react-day-picker` and `@tanstack/react-virtual` unless you import them yourself |
  | `@source '…/@openprim/ui-primitives/dist/**/*.js'`, `@import '@openprim/ui-tokens/base.css'` and `@import '@openprim/ui-tokens/theme.css'` | `@import '@openprim/ui-primitives/styles.css'`, after `@import 'tailwindcss'` |
  
  In Astro, give `client:load` and the like a file of your own, for example `src/components/ColorMode.ts` with `export { ColorModeToggle as default } from '@openprim/ui-primitives'`. Straight from the package, the page loads all components with it, the calendar too.
  
  The text editors now have a border, spacing and buttons in your colors. They need `@import '@openprim/ui-editor/styles.css'` for it, also when you use the form of `@openprim/content-react`.
- 8c5ba5a: The npm page of each package now says what it is for in the words that people search for, and its README starts with that.
- Updated dependencies [2cbe0b6]
- Updated dependencies [6eb9998]
- Updated dependencies [fa8c2af]
- Updated dependencies [8695031]
- Updated dependencies [6689bde]
- Updated dependencies [516809f]
- Updated dependencies [0ceb76b]
- Updated dependencies [3d6782b]
- Updated dependencies [d46a863]
- Updated dependencies [ff71a31]
- Updated dependencies [6783b0f]
- Updated dependencies [90151cc]
- Updated dependencies [6ec604a]
- Updated dependencies [b26126a]
- Updated dependencies [b26126a]
- Updated dependencies [a30a64d]
- Updated dependencies [617d05d]
- Updated dependencies [60cee13]
- Updated dependencies [05b6517]
- Updated dependencies [468f53e]
- Updated dependencies [d59394c]
- Updated dependencies [8141f96]
- Updated dependencies [5036e4d]
- Updated dependencies [382e670]
- Updated dependencies [8c5ba5a]
- Updated dependencies [48154ff]
  - @openprim/util@0.6.0
  - @openprim/content@0.5.0
  - @openprim/ui-editor@0.2.0

## 0.2.0

### Minor Changes

- 29ec9a9: Dialogs open in the middle, the layout components have gaps, buttons take your accent, and more fixes in the interface packages. Update them together.
  
  **How it looks**
  
  - `DialogContent` opens in the middle of the screen, with padding, and scrolls when it is too long. Before, it had no position, and its own backdrop caught the clicks. Menus, lists and tooltips open above it.
  - `ui-tokens` has the spacing that `Stack`, `Grid`, `Cluster`, `Container`, `Divider`, `ScrollArea` and `AspectRatio` ask for: `--openprim-space-1` to `--openprim-space-24`. Without it their gaps and padding were zero.
  - `Grid` counts its columns by its own width. It had one column unless another layout component was around it.
  - The focus outline has the width and color of your tokens. The browser's own outline showed before.
  - `themeToCss` mixes the accent shades from your palette. Buttons, tabs and lists were always indigo. The default palette stays as it is.
  
  **How it works**
  
  - `SelectTrigger` and `RadioGroup` take the label, hint, error and `required` of their `Field`.
  - `Calendar` gives `onSelect` the day that was clicked, also for a range or several days. It gave the end of the range or the last day, for example when somebody clicked before the start.
  - `toast()` returns the ID that `dismiss` takes.
  - The notification list says that loading failed and offers another try, and the keyboard stays there. It said that there was nothing. When "Mark read" fails, it says so. The bell follows the list when both get the same `client`.
  - Reviews keep their `purchaseId` when your server sends it. Its type is now optional, because a public list can leave it out.
  - Entries from `useContentList` and after saving have real dates, as their type says, also when your client passes on JSON.
  - Names for screen readers and voice control contain the text that people see: calendar days, "H2" in the editor, "Notifications, 1 unread", "Mark read", "Move up", "Move down", "Remove field", "Parent blocks", "Ancestor blocks" and "Block type".
  
  **What you can remove, or have to look at**
  
  - A position and padding of your own for dialogs. Classes on the child of `<DialogContent asChild>` win over ours. CSS of your own that centers a dialog without `translate` needs `translate: none`.
  - Your own `--openprim-space-*`. They win if they are on `:root` after `base.css`.
  - Your own accent shades. They still win when they come after the CSS of `themeToCss`.
  - Gaps and padding you added because ours were missing. Now you have both.
  - `id` and `aria-*` that you passed to `SelectTrigger` by hand. They win.
  - Tests that look for the old names, for example `Move Summary up`. It is `Move up: Summary` now, and `Mark "Hello" read` is `Mark read: Hello`.

### Patch Changes

- Updated dependencies [c4d5923]
- Updated dependencies [cab5e36]
- Updated dependencies [29ec9a9]
  - @openprim/content@0.4.0
  - @openprim/ui-editor@0.1.4

## 0.1.5

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
  - @openprim/ui-editor@0.1.3

## 0.1.4

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/content@0.3.1
  - @openprim/ui-editor@0.1.2

## 0.1.3

### Patch Changes

- Updated dependencies
  - @openprim/content@0.3.0

## 0.1.2

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/content@0.2.2
  - @openprim/ui-editor@0.1.1

## 0.1.1

### Patch Changes

- Updated dependencies [e118e71]
- Updated dependencies [4b4b2a3]
- Updated dependencies [d5369d2]
- Updated dependencies [47da44e]
- Updated dependencies [b1d6eee]
- Updated dependencies [5ac8095]
- Updated dependencies [3042f9c]
- Updated dependencies [92cdaf0]
- Updated dependencies [ab9a1c5]
- Updated dependencies [0483c62]
- Updated dependencies [60637af]
- Updated dependencies [219b53d]
- Updated dependencies [0d4615e]
- Updated dependencies [97740ad]
- Updated dependencies [7f8a89e]
- Updated dependencies [ec3462a]
- Updated dependencies [914c3b5]
- Updated dependencies [c09bf34]
- Updated dependencies [50d7745]
- Updated dependencies [4b1cd71]
- Updated dependencies [a4d2631]
- Updated dependencies [8013085]
- Updated dependencies [46ea767]
- Updated dependencies [a92289a]
- Updated dependencies [d178fd2]
- Updated dependencies [ec1a59c]
  - @openprim/content@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.1.3

#### Patch Changes

- Updated dependencies [c073e71]
- Updated dependencies [4db49a7]
- Updated dependencies [f498d41]
- Updated dependencies [c14c95f]
- Updated dependencies [c66998c]
- Updated dependencies [54aec29]
- Updated dependencies [b781d60]
  - `content` (0.5.0)

### 0.1.2

#### Patch Changes

- Updated dependencies [a9f50dc]
- Updated dependencies [1fd8651]
- Updated dependencies [ee63372]
- Updated dependencies [b7c7f97]
- Updated dependencies [5824112]
- Updated dependencies [801cad3]
  - `content` (0.4.0)
  - `ui-editor` (0.2.0)

### 0.1.1

#### Patch Changes

- 0b96367: Publish current content React package under a new immutable version.

### 0.1.0

#### Minor Changes

- 5a8d6b7: Add a consent surface: `useConsent` (headless, SSR-safe, version-gated storage hook over an injectable `ConsentStorage` seam) and `ConsentBanner` (bare-HTML, a11y-floored, non-terminal — accept-all / reject-all of equal prominence, no pre-checked non-necessary boxes, controlled `open` for withdrawal). Composes the pure `content/privacy` parse/default logic.
- 467726d: `useContentEntry` maps `ContentEntry.terms` to `ContentInput.termIds` (replacing the removed `taxonomy` field). Test fixtures updated to the relational terms contract.
- 806205f: Add `trash`/`restore`/`remove` to the `ContentClient` seam (host fetch adapter contract; `trash`/`restore` = POST, `remove` = DELETE). Mutations reject with nested `{ error: { code, message } }` capture-on-reject semantics unchanged.

#### Patch Changes

- Updated dependencies [a24b674]
- Updated dependencies [4ff8dca]
- Updated dependencies [ba342c2]
- Updated dependencies [be159e4]
- Updated dependencies [982f03a]
  - `content` (0.3.0)
  - `ui-editor` (0.1.0)

### 0.0.2

#### Patch Changes

- Updated dependencies [e6db44b]
  - `content` (0.2.0)

### 0.0.1

#### Patch Changes

- Updated dependencies [d323ab5]
- Updated dependencies [5cd9136]
  - `content` (0.1.0)
