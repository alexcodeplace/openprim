---
"@openprim/uploads": minor
---

`createUploads({ storage, secret })` from `@openprim/uploads` takes pictures that a browser sends straight to your storage:

- `start` checks the type, the size and the quota, and gives you a ticket and an address for this one file.
- `finish(ticket, { userId, folder, keep })` copies the file to a name that nobody can guess, checks the copy, and has you save it. When a check or `keep` fails, both files are deleted.

It works with `s3` and with `createR2Storage` when it has `presign`. The README says which CORS and lifecycle rules the bucket needs.
