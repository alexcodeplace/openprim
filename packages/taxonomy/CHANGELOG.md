# @openprim/taxonomy

## 0.1.2

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/db@0.5.5
  - @openprim/util@0.8.2

## 0.1.1

### Patch Changes

- Updated dependencies [82d904d]
  - @openprim/util@0.8.0
  - @openprim/db@0.5.3

## 0.1.0

### Minor Changes

- db1d09c: New package: categories, tags and other terms for any kind of record, such as posts, products or customers, on Postgres and Cloudflare D1. Terms can be below each other, and you can move, merge and count them. `setTerms` gives a record its terms, and `termsOf` reads them. `@openprim/taxonomy/sql` has the parts for your own queries and writes, and `@openprim/taxonomy/migrate` puts the terms of a file into a database.

### Patch Changes

- Updated dependencies [a6134be]
  - @openprim/util@0.7.0
  - @openprim/db@0.5.2
