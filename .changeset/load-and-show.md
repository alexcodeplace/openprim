---
"@openprim/util": minor
"@openprim/auth-react": patch
---

Ask your own routes, and show what they answer. `httpJson('/api')` sends and reads JSON and throws one kind of error, with a text for people. `@openprim/util/react` has three hooks: `useLoad` loads something, `useList` loads a list page by page, and `useCall` runs something and says that it runs.

What is on the screen always belongs to what you asked for. The old data stays while you load the same again, and goes at once when you ask for something else, such as another ID or filter. `{ keepData: true }` keeps it while the new one loads.

```tsx
const api = httpJson('/api')
const { items, hasMore, loadMore } = useList(({ cursor }) => api.get<Page<Order>>('/orders', { query: { cursor } }))
```
