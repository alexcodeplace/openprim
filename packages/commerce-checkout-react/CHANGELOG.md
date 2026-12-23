# @openprim/commerce-checkout-react

## 0.1.7

### Patch Changes

- Updated dependencies [a405a2e]
  - @openprim/commerce-orders-react@0.2.0
  - @openprim/commerce-checkout@0.2.3

## 0.1.6

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [afd3b5e]
- Updated dependencies [3dd68e8]
  - @openprim/commerce-checkout@0.2.2
  - @openprim/billing-react@0.1.4
  - @openprim/commerce-orders-react@0.1.4

## 0.1.5

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/billing-react@0.1.3
  - @openprim/commerce-checkout@0.2.1
  - @openprim/commerce-orders-react@0.1.3
  - @openprim/util@0.4.2

## 0.1.4

### Patch Changes

- Updated dependencies
  - @openprim/commerce-checkout@0.2.0
  - @openprim/billing-react@0.1.2
  - @openprim/commerce-orders-react@0.1.2

## 0.1.3

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- Updated dependencies [e099997]
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
- Updated dependencies [2a8b580]
  - @openprim/util@0.4.0
  - @openprim/commerce-checkout@0.1.3
  - @openprim/billing-react@0.1.1
  - @openprim/commerce-orders-react@0.1.1

## 0.1.2

### Patch Changes

- Updated dependencies [56b13db]
- Updated dependencies [8567d13]
- Updated dependencies [987b8dd]
  - @openprim/util@0.3.0
  - @openprim/commerce-checkout@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [c4abba1]
- Updated dependencies [a92289a]
  - @openprim/util@0.2.0
  - @openprim/commerce-checkout@0.1.1

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.2.0

#### Minor Changes

- d265c67: Share the existing bounded relative URL boundary and support safe same-origin payment continuations without allowing absolute HTTP redirects.

#### Patch Changes

- Updated dependencies [a8ba023]
- Updated dependencies [d265c67]
- Updated dependencies [97205fb]
  - `commerce-checkout` (0.2.0)
  - `util` (0.6.0)
  - `billing-react` (0.0.8)

### 0.1.1

#### Patch Changes

- `commerce-checkout` (0.1.1)
  - `billing-react` (0.0.7)

### 0.1.0

#### Minor Changes

- 684b8b9: Add headless complete-purchase bindings with validated server state, original-operation retries and account-isolated read recovery.

#### Patch Changes

- Updated dependencies [5cfc433]
- Updated dependencies [5f09180]
- Updated dependencies [7e1eb26]
- Updated dependencies [684b8b9]
- Updated dependencies [a917cb1]
  - `commerce-checkout` (0.1.0)
  - `commerce-orders-react` (0.1.0)

### 0.0.11

#### Patch Changes

- Updated dependencies [889bb72]
- Updated dependencies [d5e833c]
  - `commerce-checkout` (0.0.11)

### 0.0.10

#### Patch Changes

- `billing-react` (0.0.6)
  - `commerce-checkout` (0.0.10)

### 0.0.9

#### Patch Changes

- `billing-react` (0.0.5)
  - `commerce-checkout` (0.0.9)

### 0.0.8

#### Patch Changes

- `billing-react` (0.0.4)
  - `commerce-checkout` (0.0.8)

### 0.0.7

#### Patch Changes

- `commerce-checkout` (0.0.7)

### 0.0.6

#### Patch Changes

- 801cad3: Modernize package-facing compatibility for the Node 26 toolchain. Better Auth 1.7 requires the exported account schema to add `issuer`, enforce `(issuer, accountId)` uniqueness, and add JWKS metadata columns (`expiresAt`, `alg`, `crv`); existing Better Auth engine databases must apply the corresponding schema migration. React-facing packages now use React 19 element types, locale persistence remains usable when browser storage is unavailable, and the rich-text editor uses the Tiptap 3 editor and `setContent` APIs.
- Updated dependencies [1fd8651]
- Updated dependencies [801cad3]
- Updated dependencies [801cad3]
  - `commerce-checkout` (0.0.6)
  - `billing-react` (0.0.3)

### 0.0.5

#### Patch Changes

- `commerce-checkout` (0.0.5)

### 0.0.4

#### Patch Changes

- `billing-react` (0.0.2)
- `commerce-checkout` (0.0.4)

### 0.0.3

#### Patch Changes

- `billing-react` (0.0.1)
- `commerce-checkout` (0.0.3)

### 0.0.2

#### Patch Changes

- Updated dependencies [34bcf42]
  - `commerce-checkout` (0.0.2)

### 0.0.1

#### Patch Changes

- `commerce-checkout` (0.0.1)
