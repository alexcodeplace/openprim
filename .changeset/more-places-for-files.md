---
"@openprim/uploads": minor
---

Keep files on S3, in a folder of your own server or on Vercel, with the same calls as on R2 and Postgres:

- `s3({ endpoint, region, bucket, accessKeyId, secretAccessKey })` from `@openprim/uploads/s3` works with Amazon S3 and everything that speaks its language, such as R2, MinIO, Backblaze B2 and Hetzner. The same keys sign the addresses that a browser uploads to.
- `folder('/data/media')` from `@openprim/uploads/folder` needs nothing else. A file is there whole or not at all, also when an upload breaks off.
- `vercelBlob(blob)` from `@openprim/uploads/vercel-blob` takes the package `@vercel/blob` and keeps files in a private store. A name can't have `?`, `#`, `%`, `\` or `//` in it.

A store can also have `readRange` and `copy`, for a look at the start of a large file and for a copy that does not pass through your app. S3 and R2 have both. A store of your own works without them.
