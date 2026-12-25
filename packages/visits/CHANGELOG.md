# @openprim/visits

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

- 61279dc: New package: page views and visits without cookies, on Postgres or Cloudflare D1. `markPage` signs a page, `reportVisit` of `@openprim/visits/browser` reports it once somebody sees it, and `visitHandler` of `@openprim/visits/http` counts it. `readVisits` gives the days, pages, sources and searches that found nothing. It stores sums and nothing about a person.

### Patch Changes

- Updated dependencies [a6134be]
  - @openprim/util@0.7.0
  - @openprim/db@0.5.2
