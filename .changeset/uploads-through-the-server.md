---
"@openprim/uploads": minor
---

`uploads.receive(request, { folder, accept, maxBytes, quota, keep })` takes a picture that a browser sends to your own server, as the body or in a form. It refuses a request that is too long before reading it, takes the type from the bytes, stores the file and has you save it. When `keep` fails, the file is deleted. `createUploads({ storage })` needs no secret for this, and every store works.
