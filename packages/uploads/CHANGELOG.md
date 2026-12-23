# @openprim/uploads

## 0.2.0

### Minor Changes

- 62793f9: Installing `@openprim/uploads` no longer installs `@openprim/db` and `drizzle-orm`. If you use `/storage-postgres`, or your own code imports one of the two, run `npm install drizzle-orm @openprim/db` unless your `package.json` already lists them.

## 0.1.6

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.

## 0.1.5

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- c826ae4: Rewrite the description with the words people search npm for.
- Updated dependencies [3dd68e8]
  - @openprim/db@0.3.2

## 0.1.4

### Patch Changes

- - Object keys with `.` or `..` as a segment are refused.
  - `checkStorageQuota` and `assertSizeLimit` refuse sizes that are negative or not a number.
  - `parseImageDimensions` returns null for a JPEG with bytes it cannot place.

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

### 0.3.1

#### Patch Changes

- c841ac2: Correct WebP VP8 and VP8L little-endian dimension decoding and VP8L minimum header length. Reject zero dimensions, malformed lossless signatures and non-JPEG SOF lookalikes without changing the header-only parser API.

### 0.3.0

#### Minor Changes

- 9116527: Add optional opaque backend-issued object generation metadata to storage results. Preserve native versions from the same R2 put/get/head/list or multipart completion operation without additional reads, retries or body conversion. Reject malformed supplied versions with safe typed backend errors while preserving adapters and consumers that omit generation support.

### 0.2.2

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.2.1

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

### 0.2.0

#### Minor Changes

- c6a2261: Add an optional bounded PostgreSQL object-storage adapter using existing body/metadata contracts, without upload flow or presigned capabilities.

#### Patch Changes

- `db` (0.6.1)

### 0.1.1

#### Patch Changes

- ebd1a72: Keep the native multipart binding body contract aligned with the public storage
  body type, allowing applications that include both DOM and global Worker types
  to pass their actual R2 binding without an unsafe cast or a duplicate adapter.
  Runtime streaming, validation, provider receipts and failure behavior are unchanged.

### 0.1.0

#### Minor Changes

- 350d882: Add optional typed multipart storage with a native streaming R2 adapter and a
  bounded provider-neutral memory test double. Validate upload/part/result identity,
  preserve explicit abort and uncertain completion outcomes, and leave authorization,
  quota, durable progress and completed-object adoption in the consumer.

### 0.0.2

#### Patch Changes

- a437c52: Add application integration support for Better Auth GitHub/runtime/password-reset/email-verification host wiring, a Worker-safe SendGrid mail adapter, host-supplied translation fallback chains with successful-model provenance, recipient-specific RFC 8058 unsubscribe URLs, and a republish of the current uploads package surface including the R2 storage adapter.

### 0.0.1

#### Patch Changes

- d72b1ba: Initial publish — first versioned release.
