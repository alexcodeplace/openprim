# @openprim/menus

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

- 2fe182f: Use a portable item count when adding a menu link so the editor works on Cloudflare D1.
- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
  - @openprim/db@0.3.0

## 0.1.1

### Patch Changes

- d5c8c03: `addMenuItem`, `moveMenuItem`, `reorderMenuItems`, `removeMenuItem`, and `deleteMenu` share a per-menu advisory lock when given an interactive PostgreSQL handle. They validate and write in one transaction with PostgreSQL's Read Committed isolation. If called inside a transaction, the enclosing transaction controls isolation and holds the lock until it ends. Await successive menu edits within the same enclosing transaction in order. Query-only drivers such as Neon HTTP retain ordered statement-by-statement writes.

  `@openprim/db/locking` exports `supportsPostgresTransactions`, which distinguishes interactive PostgreSQL handles from query-only handles, including Neon HTTP's runtime transaction stub.
- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/db@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.0.6

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.0.5

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

### 0.0.4

#### Patch Changes

- Updated dependencies [04866bc]
  - `db` (0.6.0)

### 0.0.3

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)

### 0.0.2

#### Patch Changes

- Updated dependencies [1fd8651]
  - `db` (0.4.0)

### 0.0.1

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)
