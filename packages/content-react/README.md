# @openprim/content-react

A content editor for React with autosave, plus a consent banner.

More on the package page: [openprim.net/packages/content-react](https://openprim.net/packages/content-react)

```sh
npm install @openprim/content-react react react-dom
```

```tsx
import { ContentEditorForm, httpContent, useContentList } from '@openprim/content-react'

const client = httpContent('/api/admin/content')

export function Posts() {
  const { items, loading, error, reload } = useContentList(client, { types: ['post'] })
  if (error) return <p role="alert">{error.message}</p>
  return (
    <>
      <ul aria-busy={loading}>{items.map((entry) => <li key={entry.id}>{entry.title}</li>)}</ul>
      <ContentEditorForm client={client} entry={null} onSaved={reload} />
    </>
  )
}
```

The route behind `/api/admin/content` is `handleContent` of [`@openprim/content`](https://www.npmjs.com/package/@openprim/content). For routes of your own, write a `ContentClient` instead of `httpContent`. Each of its methods has the name of the function that it calls next to it.

`useContentEntry` has the buttons of an editor: save, publish, schedule, trash. `useAutosave` saves while someone types.

The consent banner has its own import, so it doesn't load the editor:

```tsx
import { ConsentBanner, useConsent } from '@openprim/content-react/consent'

const banner = <ConsentBanner version="2026-01" policyHref="/privacy" />
```

`useConsent` tells you what the visitor chose, so you can load analytics once they agree. After 12 months, or your `maxAgeMonths`, they are asked again.
