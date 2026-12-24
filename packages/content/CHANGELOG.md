# @openprim/content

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
