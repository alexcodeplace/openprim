# @openprim/billing-react

## 0.1.5

### Patch Changes

- Updated dependencies [a20f776]
- Updated dependencies [2d4db51]
  - @openprim/billing@0.4.0

## 0.1.4

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
- Updated dependencies [afd3b5e]
- Updated dependencies [afd3b5e]
  - @openprim/billing@0.3.0

## 0.1.3

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/billing@0.2.1

## 0.1.2

### Patch Changes

- Updated dependencies
  - @openprim/billing@0.2.0

## 0.1.1

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [de03bed]
  - @openprim/billing@0.1.3

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.0.8

#### Patch Changes

- 97205fb: Keep provider initialization and confirmation promise failures visible, redacted and owned without changing native payment intent or successful result behavior.
- Updated dependencies [be0fc6b]
- Updated dependencies [ac9a443]
- Updated dependencies [4dc87dd]
  - `billing` (0.6.0)

### 0.0.7

#### Patch Changes

- Updated dependencies [6193146]
  - `billing` (0.5.0)

### 0.0.6

#### Patch Changes

- Updated dependencies [2e832cc]
  - `billing` (0.4.0)

### 0.0.5

#### Patch Changes

- Updated dependencies [af6da2b]
  - `billing` (0.3.0)

### 0.0.4

#### Patch Changes

- Updated dependencies [34cfeef]
  - `billing` (0.2.0)

### 0.0.3

#### Patch Changes

- 801cad3: Modernize package-facing compatibility for the Node 26 toolchain. Better Auth 1.7 requires the exported account schema to add `issuer`, enforce `(issuer, accountId)` uniqueness, and add JWKS metadata columns (`expiresAt`, `alg`, `crv`); existing Better Auth engine databases must apply the corresponding schema migration. React-facing packages now use React 19 element types, locale persistence remains usable when browser storage is unavailable, and the rich-text editor uses the Tiptap 3 editor and `setContent` APIs.
- Updated dependencies [1fd8651]
  - `billing` (0.1.2)

### 0.0.2

#### Patch Changes

- Updated dependencies [560a46a]
  - `billing` (0.1.0)

### 0.0.1

#### Patch Changes

- Updated dependencies [b4ea296]
- Updated dependencies [2626769]
  - `billing` (1.0.0)
