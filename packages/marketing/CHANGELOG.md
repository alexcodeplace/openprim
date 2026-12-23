# @openprim/marketing

## 0.1.6

### Patch Changes

- Updated dependencies [d220c4b]
- Updated dependencies [f1ed793]
- Updated dependencies [4ccf8b4]
- Updated dependencies [387be4e]
  - @openprim/mail@0.3.0

## 0.1.5

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.

## 0.1.4

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- c8558d1: Installing this package no longer installs `@openprim/db` and `drizzle-orm`. If your own code imports them, run `npm install @openprim/db drizzle-orm`.
- Updated dependencies [3dd68e8]
  - @openprim/mail@0.2.4

## 0.1.3

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/db@0.3.1
  - @openprim/mail@0.2.2

## 0.1.2

### Patch Changes

- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
- Updated dependencies [8567d13]
  - @openprim/db@0.3.0
  - @openprim/mail@0.2.1

## 0.1.1

### Patch Changes

- Updated dependencies [c4abba1]
- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/mail@0.2.0
  - @openprim/db@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.1.3

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.1.2

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

### 0.1.1

#### Patch Changes

- Updated dependencies [04866bc]
  - `db` (0.6.0)

### 0.1.0

#### Minor Changes

- a437c52: Add application integration support for Better Auth GitHub/runtime/password-reset/email-verification host wiring, a Worker-safe SendGrid mail adapter, host-supplied translation fallback chains with successful-model provenance, recipient-specific RFC 8058 unsubscribe URLs, and a republish of the current uploads package surface including the R2 storage adapter.

#### Patch Changes

- Updated dependencies [a437c52]
  - `mail` (0.2.0)

### 0.0.7

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)

### 0.0.6

#### Patch Changes

- Updated dependencies [1fd8651]
- Updated dependencies [801cad3]
  - `db` (0.4.0)
  - `mail` (0.1.1)

### 0.0.5

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)

### 0.0.4

#### Patch Changes

- 254aff0: Add Brevo-native double-opt-in contact creation and immutable contact upserts.

### 0.0.3

#### Patch Changes

- Updated dependencies [f895518]
  - `db` (0.2.0)

### 0.0.2

#### Patch Changes

- Updated dependencies [0170476]
  - `mail` (0.1.0)

### 0.0.1

#### Patch Changes

- d72b1ba: Initial publish — first versioned release.
- Updated dependencies [d72b1ba]
  - `db` (0.0.1)
  - `mail` (0.0.1)
