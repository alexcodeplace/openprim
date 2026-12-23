# @openprim/commerce-catalog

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

### 0.3.2

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.3.1

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

### 0.3.0

#### Minor Changes

- 7caf0a0: Add copied bounded catalog batch reads and seller-aware public marketplace products with explicit market prices and stable pagination.

#### Patch Changes

- `db` (0.6.1)

### 0.2.1

#### Patch Changes

- Updated dependencies [04866bc]
  - `db` (0.6.0)

### 0.2.0

#### Minor Changes

- d5e833c: Add a transaction-checked variant lifecycle with stable SKU identities, exact prices and archival. Public reads and new checkout attempts exclude archived variants while committed payment recovery remains stable. Price replacement now requires an active database transaction; variant wire data carries an explicit status.

### 0.1.4

### 0.1.3

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)

### 0.1.2

#### Patch Changes

- Updated dependencies [1fd8651]
  - `db` (0.4.0)

### 0.1.1

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)

### 0.1.0

#### Minor Changes

- 0b1a962: Candidate-set faceting hook on `listProducts` — `CatalogFilter` gains optional `entityIds?: string[]` (an opaque id allow-list, e.g. from a `fields` facet query); `Page<Product>` gains optional `entityIdsCapped?: boolean`.

  `entityIds` is ANDed with the existing visibility floor (never replaces it — a candidate set may carry private/draft ids), UUID-shape-validated before binding (a malformed id can never reach the `uuid` column → no user-triggerable 500), and bounded by catalog's own `MAX_ENTITY_IDS` safe-`IN` cap (independent of any caller's cap). `undefined` = facet unused (no clause); `[]` or all-invalid = facet used with zero matches (empty page, never all-products).

  `entityIdsCapped` is set `true` ONLY when that cap truncated the candidate set, so a caller can surface "first N" instead of presenting a truncated set as complete — catalog's own truncation signal, independent of any upstream engine's `capped`.

### 0.0.1

#### Patch Changes

- Updated dependencies [f895518]
  - `db` (0.2.0)
