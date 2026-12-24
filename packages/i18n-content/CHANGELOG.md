# @openprim/i18n-content

## 0.2.0

### Minor Changes

- a88d31a: Show a record in the visitor's language, and the original where a translation is not ready:
  
  ```ts
  const locale = await visitorLocale(db, request)
  const { values, original } = await inLocale(db, { entityType: 'post', entityId: post.id }, locale, { title: post.title, body: post.body })
  // original: {} when everything is translated, or for example { body: 'missing' } or { title: 'outdated' }
  ```
  
  `listInLocale` does it for a list in one read. After an original text changed, call `sourceChanged` with the new texts: it marks the translations made from another text as outdated. `hashSource` is here too, for the `sourceHash` of a translation you save yourself.
  
  A translation that was made from another text than the one you give `inLocale` counts as outdated, also when it was finished after the change. One that somebody wrote by hand always counts.
  
  `getTranslations` and `getTranslationsFor` work as before, and still return outdated translations.
- 2e3dd15: Languages and translations work on D1. `pushSchema(db)` creates the tables there too, and `i18nContentD1Sql()` gives the statements for a migration file.
  
  `markStale` marks all fields in one statement, and none when one of the field keys is invalid.
  
  Times come from the clock of your app on both databases, so the times of one record can be compared.
- cab5e36: Delete what hangs on a record that you delete: `removeTarget(db, target, moderator)` deletes its comments, and `removeTranslations(db, { entityType, entityId })` its translations. On PostgreSQL, call them in the same transaction.
  
  `list` and `listForModeration` of comments also give the `total` when you ask `withTotal: true`.

### Patch Changes

- Updated dependencies [2458cf4]
- Updated dependencies [71f90fd]
- Updated dependencies [3eabd21]
- Updated dependencies [62d6097]
  - @openprim/db@0.4.0
  - @openprim/i18n@0.2.5

## 0.1.5

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.

## 0.1.4

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/db@0.3.2

## 0.1.3

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/db@0.3.1

## 0.1.2

### Patch Changes

- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
  - @openprim/db@0.3.0

## 0.1.1

### Patch Changes

- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/db@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.2.4

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.2.3

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

### 0.2.2

#### Patch Changes

- Updated dependencies [04866bc]
  - `db` (0.6.0)

### 0.2.1

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)

### 0.2.0

#### Minor Changes

- ee63372: Generate `uuid` and `createdAt`/`updatedAt` column defaults client-side so inserts work on SQLite/D1 as well as Postgres.

  `.defaultRandom()` and `.defaultNow()` declare a *database-side* default, and drizzle inlines that default's SQL into the INSERT. Under the SQLite dialect that emits `values (gen_random_uuid(), …, now())` — neither function exists in SQLite, so every insert into an affected table fails at runtime with `no such function`. This also prevented affected writes from recording audit entries on D1.

  The columns now use `$defaultFn` alone. `$defaultFn` binds the value as a parameter from the runtime, which both dialects accept.

  `.defaultRandom().$defaultFn(…)` does **not** work — the SQL default takes precedence and the function never runs. `i18n-content` carried that combination on `translationValue.id` and was still emitting `gen_random_uuid()`; it is corrected here.

  Hand-written DDL is unchanged, so Postgres columns keep their `DEFAULT gen_random_uuid()` / `DEFAULT now()` and any direct-SQL insert path behaves exactly as before. No package in this repo generates DDL from these schemas.

  One behavioral note at the seam: timestamps now come from the application clock rather than the database clock. Keyset pagination over `createdAt` assumes a monotonic clock, so a writer with backward clock skew can insert a row that sorts behind an already-served page boundary and is not returned by the listing.

#### Patch Changes

- Updated dependencies [1fd8651]
  - `db` (0.4.0)

### 0.1.2

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)

### 0.1.1

#### Patch Changes

- 704888e: add markFailed write seam — persists FAILED status for translator-failure rows (SP2 §8.1 store gap)

### 0.1.0

#### Minor Changes

- fc33814: Add `i18n-content` — generic EAV localized-content store keyed `(entityType, entityId, fieldKey, locale)` with a DB languages registry, machine-write protection, STALE-on-read semantics, fallback-to-default locale support, and a single-query `getTranslationsFor` batch read.
