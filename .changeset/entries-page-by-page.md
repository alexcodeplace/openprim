---
"@openprim/content-react": minor
---

`useContentList` loads the next page: `const { items, hasMore, loadMore } = useContentList(client, { types: ['post'] })`. It takes the first page from your server as `initialData`, and what it gives back fits into `QueryBoundary` and `DataTable` of `@openprim/ui-primitives`.

| Before | After |
|---|---|
| `const { nextCursor } = useContentList(client, query)` | `hasMore` and `loadMore()`, which adds the next page to `items` |
| `useContentList(client, { ...query, cursor: nextCursor })` for the next page | `loadMore()`. `cursor` and `page` in the query still say where the list starts |
| the old entries stay while another `query` loads | they go at once. `useContentList(client, query, { keepData: true })` keeps them while the new ones load |
| `const { loading } = useContentEntry(client, entry)` | `const { pending } = useContentEntry(client, entry)` |

- `total` and `statusCounts` are as before, and are counted once and not with every page.
- Nobody has to catch an error of `useContentEntry` that is in `error` already: `onClick={() => publish()}` is enough. Whoever waits for the call still gets it.
