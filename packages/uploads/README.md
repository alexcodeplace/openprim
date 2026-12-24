# @openprim/uploads

Browsers send pictures straight to your S3 or Cloudflare R2 bucket, up to the size you allow. Then it reads the first bytes to see what each file really is, and deletes the ones that don't belong.

More on the package page: [openprim.net/packages/uploads](https://openprim.net/packages/uploads)

```sh
npm install @openprim/uploads aws4fetch
```

`aws4fetch` signs the requests to S3 and R2. The other places for your files don't need it, see "Where files are kept".

## Uploads from the browser

The browser sends the file straight to your storage, so it does not pass through your server:

```ts
import { createUploads } from '@openprim/uploads'
import { s3 } from '@openprim/uploads/s3'

const storage = s3({ endpoint: env.S3_ENDPOINT, region: 'eu-central-1', bucket: 'media', accessKeyId, secretAccessKey })
const uploads = createUploads({ storage, secret: env.UPLOAD_SECRET }) // openssl rand -hex 32

// 1. The browser asks for a place. It sends file.type and file.size.
const { ticket, url, headers } = await uploads.start({
  userId, type, size,
  accept: ['image/png', 'image/jpeg'],
  maxBytes: 5_000_000,
  quota: { used, limit }, // in bytes
})

// 2. In the browser
await fetch(url, { method: 'PUT', headers, body: file })

// 3. The browser sends the ticket back.
const logo = await uploads.finish(ticket, { userId, folder: 'logos', keep: (file) => saveLogo(file) })
// { uploadId, key, type, size, width, height }
```

`finish` copies the file to a name that nobody can guess, because the address of `start` takes files until its time is over. It checks the
size and the type of the copy, and then calls `keep`. When a check or `keep` fails, both files are deleted and you get the error.

- **Take `userId` from the session,** never from the request.
- **Give `uploadId` a unique column in your table.** One ticket then saves one file, also when `finish` is called twice or the browser sends
  another file while the address still works.
- **For an exact quota, count and save in one step inside `keep`.** Somebody can start several uploads while there is room for one.
- The bucket needs a CORS rule for your site: the method `PUT` and the headers `content-type` and `if-none-match`.
- Set a lifecycle rule that deletes files in `uploads/` after a day, for uploads that nobody finished.
- It takes JPEG, PNG, WebP, AVIF and GIF. `width` and `height` are null for AVIF and GIF.
- What a visitor does wrong is an `UploadError` (`isUploadError`) with a `code`, such as `too_large`, `wrong_type` or `quota`.

`storage` is `s3`, or `r2` with `presign`. They are described under "Where files are kept".

[Upload images straight to S3 or R2 with a size limit](https://openprim.net/guides/upload-images-to-s3-r2-size-limit) has the table, the routes and the code for the browser.

## A picture through your own server

Simpler, for small files, and it works with every store:

```ts
const uploads = createUploads({ storage }) // no secret needed

export async function POST(request: Request) {
  const user = await requireUser(request) // your own check, also of where the request comes from
  const picture = await uploads.receive(request, {
    folder: 'media',
    accept: ['image/png', 'image/jpeg', 'image/webp'],
    maxBytes: 5_000_000,
    quota: { used, limit },
    keep: (file, fields) => saveMedia({ ...file, alt: fields.alt, userId: user.id }),
  })
  return Response.json(picture, { status: 201 }) // { key, type, size, width, height }
}
```

When people can send files without signing in, add `visitorLimit: limitVisitors(…)` from `@openprim/util/rate-limit`. It counts before the file is read.

The browser sends the file itself as the body, or a form with one file. The texts of the form arrive in `fields`, up to 64 KiB
together. A request without a
`content-length` is refused before it is read, the type comes from the bytes, and when `keep` fails the file is deleted. The file is read into
memory, a form up to three times, so keep `maxBytes` small.

## Subpaths

- `uploads/magic-bytes` — header-only MIME detection (JPEG/PNG/WebP/AVIF/GIF; rejects SVG/HTML/script; strict AVIF brand)
- `uploads/image-dimensions` — PNG/WebP/JPEG dimension parse from headers
- `uploads/size-limit` — `assertSizeLimit(bytes, limit)`
- `uploads/quota` — pure `checkStorageQuota(used, req, limit)`
- `uploads/presign-s3compat` — `presignR2Put` via aws4fetch (peer)
- `uploads/r2-binding` — `putObject` over native `R2Bucket`
- `uploads/s3`, `uploads/folder`, `uploads/vercel-blob`, `uploads/storage-r2`, `uploads/storage-postgres` — where files are kept

## Where files are kept

Every store has the same calls, so an app can use a folder on one server and S3 on another:

```ts
import { folder } from '@openprim/uploads/folder'
import { s3 } from '@openprim/uploads/s3'

const storage = env.S3_ENDPOINT
  ? s3({ endpoint: env.S3_ENDPOINT, region: 'eu-central-1', bucket: 'media', accessKeyId, secretAccessKey })
  : folder('/data/media')

await storage.put('logos/acme.png', bytes, { contentType: 'image/png' })
const file = await storage.get('logos/acme.png') // { body, size, contentType, etag, … }, or null
```

| Import | Keeps files in | Install | A browser can send files straight to it |
| --- | --- | --- | --- |
| `s3` from `/s3` | Amazon S3, Cloudflare R2, MinIO, Backblaze B2, Hetzner and others that speak S3 | `npm install aws4fetch` | Yes |
| `r2` from `/storage-r2` | R2, through the binding of a Worker | `npm install aws4fetch` | Yes, with `presign` |
| `folder` from `/folder` | A folder of your own server | | No |
| `vercelBlob` from `/vercel-blob` | A private store of Vercel Blob | `npm install @vercel/blob` | No |
| `postgresStorage` from `/storage-postgres` | Your Postgres | `npm install drizzle-orm` | No |
| `createMemoryStorage` from `/storage-memory` | Memory, for tests | | No |

- **S3:** `endpoint` is the address without the bucket. R2 wants the region `auto`. S3 has to know the size of a file first, so a stream is
  read into memory, up to `maxStreamBytes` (64 MiB). A `Blob` or bytes are sent as they are.
- **A folder:** what is on the disk is a record with the type and size in front of the bytes, so read it with `get` and not with a web server.
  Several servers can share the folder when they share the disk. `list` opens every file, which takes a while with many thousands.
  When the server stops in the middle of an upload, a file that ends in `.tmp` stays in the folder. You can delete those that are a day old.
- **Vercel:** pass the package itself: `import * as blob from '@vercel/blob'`, then `vercelBlob(blob)`. A name can't have `?`, `#`, `%`, `\` or
  `//` in it, because Vercel puts it into an address as it is.
- Without a `contentType`, these three save `application/octet-stream`. They never take the type from a `Blob`, because the browser wrote it.

A folder and a private store have no public address, so the file goes out through a route of yours, after your check of who may see it:

```ts
const file = await storage.get(key)
if (!file) return new Response(null, { status: 404 })
return new Response(file.body, {
  headers: { 'content-type': file.contentType ?? 'application/octet-stream', 'x-content-type-options': 'nosniff' },
})
```

The browser shows a file as the type that you saved. So save the type that you found in the bytes, as `createUploads` does, and never the one
that the visitor named: a page or an SVG would run as part of your site.

A store of your own needs `put`, `get`, `head`, `delete` and `list` (`ObjectStorageAdapter` from `/storage`). `readRange` and `copy` are optional,
and save time with large files.

## Direct-PUT bypass contract

`createUploads` does all of this. Read on when you write the steps yourself.

A presigned browser PUT uploads straight to R2; the worker never sees the bytes. So the URL has to carry the limits, and the
file is checked afterwards.

**Pre-issue (before minting the URL):** ask the browser for `file.size`. The host MUST call `checkStorageQuota(used, size, limit)`
and refuse to issue when over quota, because bytes land in R2 on PUT. Count the size as used until the upload is confirmed or has
expired, and sign it:

```ts
const staged = `uploads/${userId}/${crypto.randomUUID()}`
const { url, headers } = await storage.presignPut(staged, { expiresIn: 900, contentType: 'image/png', contentLength: size })
```

**Post-upload:** copy the file to a key that no URL was ever made for, and check the copy. The URL works until it expires, so the
staged file can still change after a check. The copy can't.

```ts
const upload = await storage.get(staged)
if (!upload) throw new Error('nothing was uploaded')
const bytes = new Uint8Array(await new Response(upload.body).arrayBuffer())
const contentType = detectMimeFromMagicBytes(bytes)
if (contentType !== 'image/png') throw new Error('not a PNG')
await storage.put(`images/${imageId}.png`, bytes, { contentType })
await storage.delete(staged)
```

This reads the whole file into memory, which suits images. Copy a large file with your provider's copy call first, and check the
copy with range reads. Give that call the content type that you found and your own `Cache-Control` and `Content-Disposition`, because
a copy keeps the headers of the staged file, and those come from the client. In the S3 API, `MetadataDirective: 'REPLACE'` does that.

**Set a lifecycle rule on `uploads/` that deletes old files.** The URL works until it expires, so the staged key can be filled again
after `delete`, and some uploads are never confirmed.

| A signed PUT holds on to | |
| --- | --- |
| The key, the declared type and the time | Always |
| The exact size | With `contentLength`. Without it the provider's own limit applies |
| "Up to 5 MB" | No. That needs a POST form with a policy, which R2 doesn't support |
| One upload only | With `createOnly: true`, while the key holds a file. The browser then sends `if-none-match`, so first allow that header in the CORS rules of the bucket |
| What is inside the file | No. Only a check of the stored bytes tells |

Send the file itself as the body, as in `fetch(url, { method: 'PUT', headers, body: file })`. The browser takes the size from it. A
stream has no size, and the bucket refuses it.

**Content-Type binding is not spoof-protection.** `presignR2Put` pins the declared type in the signature only; clients can still PUT mismatched bytes. Binding lands in `X-Amz-SignedHeaders` or it is a no-op.


## Multipart storage (experimental0.x)

`@openprim/uploads/multipart-storage` defines the provider-neutral
`MultipartStorageAdapter` port and its reference/part/error contracts.
`@openprim/uploads/multipart-r2` implements it with an injected native
R2 binding. `@openprim/uploads/multipart-memory` is a bounded test double
using a supplied ordinary storage adapter, not durable production state.

```ts
import { r2Multipart } from '@openprim/uploads/multipart-r2'
import { isMultipartStorageError } from '@openprim/uploads/multipart-storage'

const multipart = r2Multipart(env.MEDIA)
// Host authorization, exact-key ownership and quota reservation happen first.
const upload = await multipart.create(exactOwnedKey, {
  contentType: validatedContentType,
  cacheControl: 'private, no-store',
})
// Persist this reference privately. Do not accept arbitrary client key/uploadId.
const part = await multipart.uploadPart(upload, partNumber, boundedRequestBody)
// Persist the returned opaque receipt with the host's verified actual byte count.
try {
  const object = await multipart.complete(upload, orderedAcknowledgedParts)
  // Recheck ownership and object size/content before host DB adoption.
} catch (error) {
  if (!isMultipartStorageError(error)) throw error
  // A failed response is not proof that completion failed. Retain the reference
  // and reconcile existing-object state; never automatically abort or recreate.
  throw error
}
// An explicit user cancellation can await multipart.abort(upload) while pending.
```

There are no automatic retries, whole-object reads, hidden HEAD calls, transient
credentials or automatic cleanup. The R2 adapter forwards stream identity.
Invalid keys/references, part numbers or completion lists fail before backend
operations. Provider errors become typed generic errors without private payloads.

The host owns supported file size, actual per-part byte limits, uniform non-final
part sizes, content validation, session expiry, actor/parent/tier ownership,
persistent progress and uncertain-outcome recovery. The adapter does not create
an HTTP endpoint, quota ledger, upload scheduler or permissions model. It never
claims a reference proves that a pending upload still exists.

For tests, compose `createMemoryMultipartStorage({storage: createMemoryStorage(),
maxBufferedBytes: 1024, maxPendingUploads: 2})`. The bounds cover pending uploaded
parts and reservations; the supplied completed-object store has its own lifetime.
This deliberately buffers test bytes and is not a Worker large-file runtime.
Concurrent operations on the same pending upload are refused instead of silently
racing completion; failed completion preserves its acknowledged parts.

The R2 subpath uses the optional type-only `@cloudflare/workers-types` peer to
match native stream declarations. The neutral port and memory adapter need no
Cloudflare types or runtime SDK; the adapter preserves body identity.

## Bounded native PostgreSQL object storage

`@openprim/uploads/storage-postgres` uses Drizzle, so your project needs it too: `npm install drizzle-orm`. The other
entries work without it.

```ts
import { postgresStorage, postgresStorageSchema } from '@openprim/uploads/storage-postgres'

// Compose postgresStorageSchema into the host's normal generated migration first.
const objects = postgresStorage(db, { namespace: 'product-images', maxObjectBytes: 5 * 1024 * 1024 })
await objects.put('image-id.png', validatedBytes, { contentType: 'image/png' })
```

This optional backend implements `ObjectStorageAdapter`: put/get/head/delete/list, not
presigned URLs. It captures the namespace and explicit write cap once, stores binary bytes
and metadata in one atomic native row, and respects a supplied transaction's lifetime and
rollback. It does not open a connection, migrate on import, approve an upload or decide who
may read a product's image. Use the existing MIME/dimension/size/quota leaves and actual host
ownership checks before storage/adoption. The maximum native object is16MiB; this is a bounded
reference backend, not the500MiB multipart provider or a large-blob throughput claim.

`pushPostgresStorageSchema(q)` is explicit idempotent native DDL for module conformance or
simple consumers. Applications may instead export `postgresStorageSchema` to their regular
migration generator. Literal prefix pages use stable C-collated key order and return metadata
only. Missing exact keys return null; backend/corrupt-byte failures remain safe StorageError
failures. Lowering a future write cap does not hide existing bounded stored objects.

ReadableStream bodies must emit positive-length Uint8Array chunks and terminate; a stream
that closes without chunks creates an empty object. Byte caps are charged on actual data,
not headers. The adapter cancels/relinquishes malformed or excessive streams before any
write. A failed acknowledgement does not cause the adapter to retry or delete another source.

## Optional object generations

`StorageObjectHead` (including get/list results), `PutResult`, native R2 put
results and multipart completion can carry `version?: string`. This is an opaque
backend-issued per-write generation scoped to the adapter namespace and exact key.
R2 forwards it from the same operation as the metadata/body; no extra HEAD, read
or retry is added. An omitted version stays absent. A supplied empty or non-string
version fails with safe `StorageError('backend')`, or
`MultipartStorageError('backend', 'complete', ...)` for multipart completion.

A version is not an ETag, content hash, timestamp, authorization token or a
historical-read capability. Memory/native PostgreSQL adapters may omit it.
Existing consumers can ignore this optional metadata. A host requiring generation
binding must reject absence, compare the expected version with the actual get
result, compute its own exact content digest, and retain ownership/content-revision
fencing. Upload admission, moderation and conditional-write policy remain host-owned.
