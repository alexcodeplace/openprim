---
"@openprim/uploads-react": minor
---

The media library uses the same words as every other list, and takes its first page from your server as `initialData`. `useUpload` has the last file that arrived as `item`.

| Before | After |
|---|---|
| `list` of your `MediaClient` answers with `{ items, cursor }`, without a `cursor` at the end | `{ items, nextCursor }`, with `null` at the end. It still gets `{ cursor, limit }` |
| `await refresh()` of `useMediaLibrary` | `reload()`. It gives nothing back, and `loading` says when it is done |
| `loading` of `useMediaLibrary` while the next page comes | `loadingMore` |
| `remove(key)` ends well when it fails, and `error` is set | it throws, and `error` is set |
| `loadMore()` ends well when it fails, and `error` is set | it throws, and `error` is set |
| `const { uploading } = useUpload(client)` | `const { pending } = useUpload(client)` |

Nobody has to catch an error that is in `error` already: `onClick={() => remove(key)}` is enough. `@openprim/util` comes along.
