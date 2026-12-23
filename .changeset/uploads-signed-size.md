---
"@openprim/uploads": minor
---

A presigned upload can be bound to the exact size of the file and to an empty key.

- `presignPut` takes `contentLength`, and `presignR2Put` takes it in a new last argument. The bucket accepts only a body of that size. **Pass the size that you give to `checkStorageQuota`.** Nothing changes in the browser, as long as the body is a file or a blob.
- `createOnly: true` signs `If-None-Match: *`, so the URL works only while the key is empty. The browser has to send that header, so first allow `if-none-match` in the CORS rules of the bucket.
- `presignPut` gives you a URL only when all of this is signed. Otherwise it throws `PresignHeaderError`.
- The README has the steps to confirm an upload. Follow them, also if your app already does this in another way. They include a lifecycle rule on the folder for new uploads, and the headers to set when you copy a large file.
- An adapter of your own should honor the two options or refuse them. The URL of `createMemoryStorage` names both limits, so that a test can check them.
