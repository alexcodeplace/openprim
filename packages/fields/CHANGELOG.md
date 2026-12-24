# @openprim/fields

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
