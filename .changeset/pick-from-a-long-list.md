---
"@openprim/ui-primitives": minor
"@openprim/fields-react": minor
---

Pick one or several entries from a list that is too long to show: `<Combobox label="Authors" multiple load={({ query, cursor }) => api.get('/authors', { query: { query, cursor } })} value={authors} onValueChange={setAuthors} />`. With `options` it searches in a list that you have already.

| Before | After |
|---|---|
| `<AsyncOptionSearch source={{ search }} onChoose={add} selectedKeys={keys} label="Users" />` from `@openprim/fields-react` | `<Combobox multiple load={search} value={users} onValueChange={setUsers} label="Users" />` from `@openprim/ui-primitives` |
| options with `{ key, label, value, description }` | `{ value, label, description }`, where `value` is the text that was `key`. Everything else in an option comes back with it |
| `search({ query, cursor, limit, signal })`, with `cursor: null` for the first page | `load({ query, cursor, signal })`, without a `cursor` for the first page. How many you send is up to you |
| `minQueryLength={2}` | give back an empty page: `load={({ query }) => query.length < 2 ? { items: [], nextCursor: null } : …}` in an `async` function |
| the types `AsyncFieldOption`, `AsyncFieldOptionPage`, `AsyncFieldOptionRequest`, `AsyncFieldOptionSource` and `AsyncOptionSearchProps` | `ComboboxOption`, `ComboboxRequest` and `ComboboxProps` |

`@openprim/fields-react` no longer needs `@openprim/ui-primitives`.
