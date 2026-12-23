# @openprim/i18n-react

## 0.1.4

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
  - @openprim/i18n@0.2.4

## 0.1.3

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/i18n@0.2.3

## 0.1.2

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/i18n@0.2.2

## 0.1.1

### Patch Changes

- Updated dependencies [13de573]
  - @openprim/i18n@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.0.7

#### Patch Changes

- Updated dependencies [c841ac2]
  - `i18n` (0.1.0)

### 0.0.6

#### Patch Changes

- `i18n` (0.0.6)

### 0.0.5

#### Patch Changes

- `i18n` (0.0.5)

### 0.0.4

#### Patch Changes

- 801cad3: Modernize package-facing compatibility for the Node 26 toolchain. Better Auth 1.7 requires the exported account schema to add `issuer`, enforce `(issuer, accountId)` uniqueness, and add JWKS metadata columns (`expiresAt`, `alg`, `crv`); existing Better Auth engine databases must apply the corresponding schema migration. React-facing packages now use React 19 element types, locale persistence remains usable when browser storage is unavailable, and the rich-text editor uses the Tiptap 3 editor and `setContent` APIs.
- `i18n` (0.0.4)

### 0.0.3

#### Patch Changes

- `i18n` (0.0.3)

### 0.0.2

#### Patch Changes

- Updated dependencies [7d474ec]
  - `i18n` (0.0.2)

### 0.0.1

#### Patch Changes

- d72b1ba: Initial publish — first versioned release.
- Updated dependencies [d72b1ba]
  - `i18n` (0.0.1)
