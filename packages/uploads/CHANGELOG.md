# @openprim/uploads

## 0.3.0

### Minor Changes

- 53eb9ff: Keep files on S3, in a folder of your own server or on Vercel, with the same calls as on R2 and Postgres:
  
  - `s3({ endpoint, region, bucket, accessKeyId, secretAccessKey })` from `@openprim/uploads/s3` works with Amazon S3 and everything that speaks its language, such as R2, MinIO, Backblaze B2 and Hetzner. The same keys sign the addresses that a browser uploads to.
  - `folder('/data/media')` from `@openprim/uploads/folder` needs nothing else. A file is there whole or not at all, also when an upload breaks off.
  - `vercelBlob(blob)` from `@openprim/uploads/vercel-blob` takes the package `@vercel/blob` and keeps files in a private store. A name can't have `?`, `#`, `%`, `\` or `//` in it.
  
  A store can also have `readRange` and `copy`, for a look at the start of a large file and for a copy that does not pass through your app. S3 and R2 have both. A store of your own works without them.
- 245c240: `createUploads({ storage, secret })` from `@openprim/uploads` takes pictures that a browser sends straight to your storage:
  
  - `start` checks the type, the size and the quota, and gives you a ticket and an address for this one file.
  - `finish(ticket, { userId, folder, keep })` copies the file to a name that nobody can guess, checks the copy, and has you save it. When a check or `keep` fails, both files are deleted.
  
  It works with `s3` and with `createR2Storage` when it has `presign`. The README says which CORS and lifecycle rules the bucket needs.
- 629f370: A presigned upload can be bound to the exact size of the file and to an empty key.
  
  - `presignPut` takes `contentLength`, and `presignR2Put` takes it in a new last argument. The bucket accepts only a body of that size. **Pass the size that you give to `checkStorageQuota`.** Nothing changes in the browser, as long as the body is a file or a blob.
  - `createOnly: true` signs `If-None-Match: *`, so the URL works only while the key is empty. The browser has to send that header, so first allow `if-none-match` in the CORS rules of the bucket.
  - `presignPut` gives you a URL only when all of this is signed. Otherwise it throws `PresignHeaderError`.
  - The README has the steps to confirm an upload. Follow them, also if your app already does this in another way. They include a lifecycle rule on the folder for new uploads, and the headers to set when you copy a large file.
  - An adapter of your own should honor the two options or refuse them. The URL of `createMemoryStorage` names both limits, so that a test can check them.
- 78f1762: `uploads.receive(request, { folder, accept, maxBytes, quota, keep })` takes a picture that a browser sends to your own server, as the body or in a form. It refuses a request that is too long before reading it, takes the type from the bytes, stores the file and has you save it. When `keep` fails, the file is deleted. `createUploads({ storage })` needs no secret for this, and every store works.

### Patch Changes

- 37b7830: One place turns our errors into answers for your visitors:
  
  ```ts
  import { errorResponse } from '@openprim/util/errors'
  
  app.onError((error) => errorResponse(error, texts))
  ```
  
  - Every answer has the same shape: `{ error: { code, message, fields: [{ field, code, message }] } }`.
  - `texts` is your own list from code to text. Visitors never read our messages.
  - Each error that a visitor may know about has its status now. Everything else is a 500 without details.
  - `publicError(error)` gives you the code, the status and the fields if you write the answer yourself.
  
  Your own checks, such as `isOrderNotFoundError`, work as before.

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
