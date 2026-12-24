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
| a client that is made in the component is fine | make it once, outside the component |
| `const { uploading } = useUpload(client)` | `const { pending } = useUpload(client)` |

An error shows up once: in `error` when your screen uses it, and nobody has to catch it then. Otherwise the call throws it to your `Button` or `Form`, and to the browser when nobody waits. `@openprim/util` comes along.

**Make the client once,** outside your components or with `useMemo`. Another client starts again and shows nothing of the one before, so a hook that loads ends in an error that says so when the client is new in every render. If somebody else can sign in without a new page, give the screen the user as its `key`.
