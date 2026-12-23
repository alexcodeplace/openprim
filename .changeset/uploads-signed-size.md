---
"@openprim/uploads": minor
---

A presigned upload can be bound to the exact size of the file and to an empty key.

- `presignPut` takes `contentLength`, and `presignR2Put` takes it in a new last argument. The bucket then refuses a body of any other size. **Pass the size that you give to `checkStorageQuota`.** Nothing changes in the browser, as long as the body is a file or a blob.
- `createOnly: true` signs `If-None-Match: *`, so the URL works only while the key is empty. The browser has to send that header, so first allow `if-none-match` in the CORS rules of the bucket.
- Where a runtime does not let one of these be signed, `presignPut` throws `PresignHeaderError` instead of giving you a URL without the limit.
- The README says how to confirm an upload: copy it to a key that no URL was made for, and check the copy. If you check the uploaded file in its place, change that.
- An adapter of your own should honor the two options or refuse them.
