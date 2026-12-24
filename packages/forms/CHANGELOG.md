# @openprim/forms

## 0.4.0

### Minor Changes

- 5fb6bbf: Form submissions work on D1: pass the D1 client to `createDbSubmissionStore`. `pushSchema(db)` creates the table, on Postgres and on D1, and `formsD1Sql()` gives the statements for a D1 migration file.
  
  `min` and `max` count characters on email, url and tel fields too, as they do on text fields.
  
  A file or an object in a field is an error with the code `type`, and so are spaces in a number field. A file input that nobody used counts as empty.
  
  **What you have to do:**
  
  - If an email, url or tel field of yours has `min` or `max`, check that the number fits. It had no effect on these fields before.
  - If your form has a file input, leave it out of the `fields` of the form and handle the file yourself.
- adc7355: Take in a form with one call:
  
  ```ts
  import { backWithErrors, formToken, receiveForm } from '@openprim/forms/receive'
  
  const hidden = await formToken(form, secret) // the hidden fields, when you render the form
  const result = await receiveForm(request, { form, store, secret, ip }) // { ok, value, repeated } or { ok: false, errors, values }
  ```
  
  It reads a normal post or JSON, checks the trap field and the time, and saves the message with the browser and the page it came from. A double click saves one message. For forms without JavaScript, `backWithErrors` sends the visitor back and `readBack` gives the page what they typed.
  
  `forgetSenders(db, { olderThanDays })` from `/store` removes the address and browser of older messages. `recordSubmission` and `store.record` take an `id`, with which the same message is saved once.

### Patch Changes

- Updated dependencies [2458cf4]
- Updated dependencies [4a081aa]
- Updated dependencies [37b7830]
  - @openprim/util@0.5.0

## 0.3.0

### Minor Changes

- 62793f9: Installing `@openprim/forms` no longer installs `@openprim/db` and `drizzle-orm`. If you use `/store`, or your own code imports one of the two, run `npm install drizzle-orm @openprim/db` unless your `package.json` already lists them.

## 0.2.4

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/db@0.3.2
  - @openprim/util@0.4.2

## 0.2.3

### Patch Changes

- A URL field accepts http and https addresses. Values stored earlier are not changed.

## 0.2.2

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [e099997]
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
- Updated dependencies [2a8b580]
  - @openprim/util@0.4.0
  - @openprim/db@0.3.1

## 0.2.1

### Patch Changes

- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
- Updated dependencies [56b13db]
- Updated dependencies [8567d13]
- Updated dependencies [987b8dd]
  - @openprim/db@0.3.0
  - @openprim/util@0.3.0

## 0.2.0

### Minor Changes

- 8983b84: `createDbSubmissionStore().list` pages by `(createdAt, id)` instead of `createdAt` alone, so submissions that share a millisecond across a page boundary are no longer skipped. `nextCursor` is now an opaque string; pass it back unchanged. Cursors issued by earlier versions (a bare `createdAt` ISO string) are still accepted, and a malformed cursor rejects with `RangeError`. `formsTableSql` creates the index `form_submissions_form_created_id_idx` on `(form_id, created_at DESC, id DESC)` that this query uses; existing databases should create it too (the old `form_submissions_form_created_idx` is then redundant and can be dropped).

### Patch Changes

- a92289a: Every export of these packages now also has a `"default"` condition pointing at the same ESM file as `"import"`. CommonJS-based loaders, such as the one drizzle-kit uses to read schema files, can now resolve them (with only `"import"` they failed with `ERR_PACKAGE_PATH_NOT_EXPORTED`). ESM consumers are unaffected.
- Updated dependencies [c4abba1]
- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/util@0.2.0
  - @openprim/db@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.3.6

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.3.5

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

### 0.3.4

#### Patch Changes

- Updated dependencies [d265c67]
  - `util` (0.6.0)
  - `db` (0.6.1)

### 0.3.3

#### Patch Changes

- Updated dependencies [04866bc]
  - `db` (0.6.0)

### 0.3.2

#### Patch Changes

- Updated dependencies [ef125bd]
  - `util` (0.5.0)
  - `db` (0.5.1)

### 0.3.1

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)

### 0.3.0

#### Minor Changes

- ee63372: Generate `uuid` and `createdAt`/`updatedAt` column defaults client-side so inserts work on SQLite/D1 as well as Postgres.

  `.defaultRandom()` and `.defaultNow()` declare a *database-side* default, and drizzle inlines that default's SQL into the INSERT. Under the SQLite dialect that emits `values (gen_random_uuid(), …, now())` — neither function exists in SQLite, so every insert into an affected table fails at runtime with `no such function`. This also prevented affected writes from recording audit entries on D1.

  The columns now use `$defaultFn` alone. `$defaultFn` binds the value as a parameter from the runtime, which both dialects accept.

  `.defaultRandom().$defaultFn(…)` does **not** work — the SQL default takes precedence and the function never runs. `i18n-content` carried that combination on `translationValue.id` and was still emitting `gen_random_uuid()`; it is corrected here.

  Hand-written DDL is unchanged, so Postgres columns keep their `DEFAULT gen_random_uuid()` / `DEFAULT now()` and any direct-SQL insert path behaves exactly as before. No package in this repo generates DDL from these schemas.

  One behavioral note at the seam: timestamps now come from the application clock rather than the database clock. Keyset pagination over `createdAt` assumes a monotonic clock, so a writer with backward clock skew can insert a row that sorts behind an already-served page boundary and is not returned by the listing.

#### Patch Changes

- Updated dependencies [fd62ea1]
- Updated dependencies [1fd8651]
  - `util` (0.4.0)
  - `db` (0.4.0)

### 0.2.3

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)

### 0.2.2

#### Patch Changes

- Updated dependencies [a708afa]
  - `util` (0.3.0)
  - `db` (0.2.2)

### 0.2.1

#### Patch Changes

- Updated dependencies [7d474ec]
  - `util` (0.2.0)
  - `db` (0.2.1)

### 0.2.0

#### Minor Changes

- 267d3fb: Add `formsTableSql()` — idempotent DDL helper emitting `CREATE TABLE IF NOT EXISTS form_submissions` plus the `(form_id, created_at DESC)` index, matching `schema.ts` exactly. Hosts provision schema per-statement-split on neon-http (same pattern as `commentsTableSql`).

### 0.1.0

#### Minor Changes

- ed93ce1: New module `forms` (L2) — typed form schema + validate-then-store pipeline behind a db-agnostic store seam + an anti-spam seam. Web-standard core, validator-agnostic (no Zod baked). Subpaths: `.` (defineForm + validateSubmission, import-light) · `./antispam` (honeypot + HMAC-signed time-trap + challenge seam) · `./store` (SubmissionStore contract + db reference adapter + recordSubmission). Validation is a Hard floor (drops undeclared keys, default per-field payload cap); anti-spam FLAGS not drops (data-loss floor); store reads are formId-scoped (IDOR floor).

#### Patch Changes

- Updated dependencies [f895518]
- Updated dependencies [c80eaad]
- Updated dependencies [324de71]
  - `db` (0.2.0)
  - `util` (0.1.0)
