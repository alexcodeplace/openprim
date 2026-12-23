# @openprim/record-store

## 0.2.0

### Minor Changes

- 62793f9: Installing `@openprim/record-store` no longer installs `@openprim/db` and `drizzle-orm`. If you use `/querier`, or your own code imports one of the two, run `npm install drizzle-orm @openprim/db` unless your `package.json` already lists them.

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

- a92289a: Every export of these packages now also has a `"default"` condition pointing at the same ESM file as `"import"`. CommonJS-based loaders, such as the one drizzle-kit uses to read schema files, can now resolve them (with only `"import"` they failed with `ERR_PACKAGE_PATH_NOT_EXPORTED`). ESM consumers are unaffected.
- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/db@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.1.7

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.1.6

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

### 0.1.5

#### Patch Changes

- Updated dependencies [04866bc]
  - `db` (0.6.0)

### 0.1.4

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)

### 0.1.3

#### Patch Changes

- 801cad3: Preserve adopter compatibility while validating the modernization against newer peer majors: Google GenAI 1/2, Cloudflare Workers types 4/5, ioredis 5/6, Postmark 4/5, and web-vitals 4-6. The implementation remains compatible with both the previous supported peer line and the newly tested line instead of forcing an unnecessary breaking peer floor.
- Updated dependencies [1fd8651]
  - `db` (0.4.0)

### 0.1.2

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)

### 0.1.1

#### Patch Changes

- Updated dependencies [f895518]
  - `db` (0.2.0)

### 0.1.0

#### Minor Changes

- 0170476: add record-store (append-and-query immutable record log: `RecordStore<T>` = `append(record)` + keyset-paginated `list(filter)` sorted/cursored on numeric `(createdAtMs, seq)`; in-memory adapter (zero-dep L0) + `./querier` (drizzle over `Querier<S>`) + `./d1` (raw D1, host-owned table + `recordStoreD1TableSql` DDL helper); one tri-backend cross-faithfulness conformance suite. `RecordStoreAdmin<T>` get/delete type-defined, impl deferred to first embed)
