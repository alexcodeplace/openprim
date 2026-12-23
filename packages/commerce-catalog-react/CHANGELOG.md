# @openprim/commerce-catalog-react

## 0.1.3

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
  - @openprim/commerce-catalog@0.1.5

## 0.1.2

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/commerce-catalog@0.1.4

## 0.1.1

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [de03bed]
  - @openprim/commerce-catalog@0.1.3

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.1.1

#### Patch Changes

- Updated dependencies [7caf0a0]
  - `commerce-catalog` (0.3.0)

### 0.1.0

#### Minor Changes

- d5e833c: Add a transaction-checked variant lifecycle with stable SKU identities, exact prices and archival. Public reads and new checkout attempts exclude archived variants while committed payment recovery remains stable. Price replacement now requires an active database transaction; variant wire data carries an explicit status.

#### Patch Changes

- Updated dependencies [d5e833c]
  - `commerce-catalog` (0.2.0)

### 0.0.1

#### Patch Changes

- Updated dependencies [0b1a962]
  - `commerce-catalog` (0.1.0)
