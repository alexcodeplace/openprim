---
"@openprim/util": minor
"@openprim/auth-react": patch
---

Ask your own routes, and show what they answer. `httpJson('/api')` sends and reads JSON and throws one kind of error, with a text for people. `@openprim/util/react` has three hooks: `useLoad` loads something, `useList` loads a list page by page, and `useCall` runs something and says that it runs.

```tsx
const api = httpJson('/api')
const { items, hasMore, loadMore } = useList(({ cursor }) => api.get<Page<Order>>('/orders', { query: { cursor } }))
```
