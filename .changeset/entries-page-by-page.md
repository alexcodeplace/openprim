---
"@openprim/content-react": minor
---

`useContentList` loads the next page: `const { items, hasMore, loadMore } = useContentList(client, { types: ['post'] })`. It takes the first page from your server as `initialData`, and what it gives back fits into `QueryBoundary` and `DataTable` of `@openprim/ui-primitives`.

| Before | After |
|---|---|
| `const { nextCursor } = useContentList(client, query)` | `hasMore` and `loadMore()`, which adds the next page to `items` |
| `useContentList(client, { ...query, cursor: nextCursor })` for the next page | `loadMore()`. `cursor` and `page` in the query still say where the list starts |
| the old entries stay while another `query` loads | they go at once. `useContentList(client, query, { keepData: true })` keeps them while the new ones load |
| `publish`, `unpublish`, `schedule`, `trash` and `restore` of `useContentEntry` give `{ id, slug, type }` | they give the entry, and `entry` shows it at once |
| `schedule('2027-01-01T00:00:00Z')` of `useContentEntry` | `schedule(new Date('2027-01-01T00:00:00Z'))` |
| `ContentEditorForm` with `entry={null}` creates an entry with every save | the first save creates it, and the next ones change it. For another new one, give the form a new `key` |
| `const { loading } = useContentEntry(client, entry)` | `const { pending } = useContentEntry(client, entry)` |

- `total` and `statusCounts` are as before, and are counted once and not with every page.
- An error shows up once: in `error` when your screen uses it, and nobody has to catch it then. Otherwise the call throws it to your `Button` or `Form`, and to the browser when nobody waits.
- **Make the client once,** outside your components or with `useMemo`. Another client starts again and shows nothing of the one before, so a hook that loads ends in an error that says so when the client is new in every render. If somebody else can sign in without a new page, give the screen the user as its `key`.
- The calls of `useContentEntry` run one after the other, and their answers stay with the entry that they were made for.
