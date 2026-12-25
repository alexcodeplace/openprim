# @openprim/i18n

## 0.2.9

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/util@0.8.2

## 0.2.8

### Patch Changes

- Updated dependencies [82d904d]
  - @openprim/util@0.8.0

## 0.2.7

### Patch Changes

- Updated dependencies [a6134be]
  - @openprim/util@0.7.0

## 0.2.6

### Patch Changes

- Updated dependencies [2cbe0b6]
- Updated dependencies [fa8c2af]
- Updated dependencies [516809f]
- Updated dependencies [0ceb76b]
- Updated dependencies [d46a863]
- Updated dependencies [6ec604a]
- Updated dependencies [05b6517]
- Updated dependencies [8141f96]
- Updated dependencies [5036e4d]
- Updated dependencies [382e670]
- Updated dependencies [8c5ba5a]
  - @openprim/util@0.6.0

## 0.2.5

### Patch Changes

- Updated dependencies [2458cf4]
- Updated dependencies [4a081aa]
- Updated dependencies [37b7830]
  - @openprim/util@0.5.0

## 0.2.4

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.

## 0.2.3

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/util@0.4.2

## 0.2.2

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [e099997]
- Updated dependencies [de03bed]
- Updated dependencies [2a8b580]
  - @openprim/util@0.4.0

## 0.2.1

### Patch Changes

- Updated dependencies [56b13db]
- Updated dependencies [8567d13]
- Updated dependencies [987b8dd]
  - @openprim/util@0.3.0

## 0.2.0

### Minor Changes

- 13de573: `resolveLocale` accepts an optional third argument, `{ sources }`, that lists which of `'path'`, `'cookie'` and `'accept-language'` to consult and in what order. Pass `{ sources: ['path'] }` on SEO sites so `/` always resolves to the default locale regardless of the visitor's cookie or `Accept-Language`. Calls without the argument behave as before.

### Patch Changes

- Updated dependencies [c4abba1]
- Updated dependencies [a92289a]
  - @openprim/util@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.1.0

#### Minor Changes

- c841ac2: Expose raw-template interpolation with opt-in dual-brace compatibility and own-property substitution. Preserve existing t behavior while sharing the substitution mechanism.

### 0.0.6

#### Patch Changes

- Updated dependencies [d265c67]
  - `util` (0.6.0)

### 0.0.5

#### Patch Changes

- Updated dependencies [ef125bd]
  - `util` (0.5.0)

### 0.0.4

#### Patch Changes

- Updated dependencies [fd62ea1]
  - `util` (0.4.0)

### 0.0.3

#### Patch Changes

- Updated dependencies [a708afa]
  - `util` (0.3.0)

### 0.0.2

#### Patch Changes

- 7d474ec: Add the `./memo` seam: a bounded LRU `memoize` with a stable, key-order-insensitive default key — the R3 hard-floor fix for unbounded request-keyed native memoization. `i18n` formatter/plural caches migrate onto it (swap-survival, no public API change).
- Updated dependencies [7d474ec]
  - `util` (0.2.0)

### 0.0.1

#### Patch Changes

- d72b1ba: Initial publish — first versioned release.
