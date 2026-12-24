---
"@openprim/query-react": minor
---

Load what the next page needs when somebody points at its link, in one call: `<a href="/orders" {...usePrefetchOnIntent(ordersQuery)}>Orders</a>`. It takes the queries that the page uses, and loads nothing without a connection, on a very slow one, or for people who save data. `useOptimisticMutation` shows a change at once and takes it back when the server refuses.

| Before | After |
|---|---|
| `const task = createQueryPreloadTask(client, ordersQuery)` and `usePrefetchOnIntent(task.key, (_client, { signal }) => task.run(signal))` | `usePrefetchOnIntent(ordersQuery)`, or a list of queries |
| `usePrefetchOnIntent('orders', (client) => client.prefetchQuery(ordersQuery))` | `usePrefetchOnIntent(ordersQuery)` |
| `usePrefetchOnIntent(key, () => import('./OrdersPage'))` | `usePreloadIntent(preloader, [{ key, run: () => import('./OrdersPage') }])` |
| `useMutation(createOptimisticMutation({ queryClient, queryKey, mutationFn, apply }))` | `useOptimisticMutation({ queryKey, mutationFn, apply })` |
| the types `PrefetchContext` and `PrefetchCallback` | gone |
| the type `CreateOptimisticMutationOptions` | `OptimisticMutationOptions`, without `queryClient` |
| the type `OptimisticMutationOptions` for what `createOptimisticMutation` gave back | it is what `useOptimisticMutation` takes |
