# @openprim/content-react

The writing side of `@openprim/content` for React: a form for a post, plus hooks to list, autosave, schedule and publish. It goes into an admin page of your own and talks to one route on your server.

More on the package page: [openprim.net/packages/content-react](https://openprim.net/packages/content-react)

```sh
npm install @openprim/content-react react react-dom
```

```tsx
import { ContentEditorForm, httpContent, useContentList } from '@openprim/content-react'

const client = httpContent('/api/admin/content')

export function Posts() {
  const { items, loading, error, reload, hasMore, loadMore } = useContentList(client, { types: ['post'] })
  return (
    <>
      {error && <p role="alert">{error.message}</p>}
      <ul aria-busy={loading}>{items.map((entry) => <li key={entry.id}>{entry.title}</li>)}</ul>
      {hasMore && <button onClick={() => loadMore()}>Show more</button>}
      <ContentEditorForm client={client} entry={null} onSaved={reload} />
    </>
  )
}
```

The route behind `/api/admin/content` is `handleContent` of [`@openprim/content`](https://www.npmjs.com/package/@openprim/content). For routes of your own, write a `ContentClient` instead of `httpContent`. Each of its methods has the name of the function that it calls next to it.

[Add a CMS to an existing Astro project on Cloudflare D1](https://openprim.net/guides/add-cms-to-existing-astro-project-cloudflare-d1) has the route and the page around this form.

`useContentEntry(client, entry)` has the buttons of an editor: save, publish, schedule, trash. `pending` is true while one runs, and `error` says why it failed. They run one after the other, so each save has the version of the one before. `useAutosave` saves while someone types.

`ContentEditorForm` goes on with the entry that it has created. For another new one, give it a new `key`.
