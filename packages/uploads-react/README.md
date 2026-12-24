# @openprim/uploads-react

A React hook that uploads a file and tells you how far it is, and a media library to pick from. Both talk to routes of your own.

More on the package page: [openprim.net/packages/uploads-react](https://openprim.net/packages/uploads-react)

```sh
npm install @openprim/uploads-react @openprim/util react react-dom
```

```tsx
import { MediaLibrary, useUpload, type MediaClient } from '@openprim/uploads-react'
import { httpJson } from '@openprim/util/calls/browser'

const api = httpJson('/api/media')

/** Your routes. */
const media: MediaClient = {
  upload(file, { signal } = {}) {
    const form = new FormData()
    form.set('file', file)
    return api.post('', form, { signal })
  },
  list: ({ cursor, limit } = {}) => api.get('', { query: { cursor, limit } }), // { items, nextCursor }
  remove: (key) => api.delete(`/${encodeURIComponent(key)}`),
}

export function Pictures({ onPick }: { onPick: (url: string) => void }) {
  return <MediaLibrary client={media} onSelect={(item) => onPick(item.url)} />
}

export function Avatar() {
  const { upload, pending, item, error } = useUpload(media)
  return (
    <>
      <input
        type="file"
        accept="image/*"
        aria-label="Upload a picture"
        disabled={pending}
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) upload(file)
        }}
      />
      {item && <img src={item.url} alt="Your new picture" />}
      {error && <p role="alert">{error.message}</p>}
    </>
  )
}
```

`useMediaLibrary(media)` has the same list for a screen of your own. Check the file's size and type there, for example with [`@openprim/uploads`](https://www.npmjs.com/package/@openprim/uploads). `useUpload` sends one file at a time. For a progress bar, have your `upload` call `onProgress` with a number from 0 to 1, and show `progress`.
