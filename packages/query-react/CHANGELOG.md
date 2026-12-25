# @openprim/query-react

## 0.3.3

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/util@0.8.2

## 0.3.2

### Patch Changes

- Updated dependencies [82d904d]
  - @openprim/util@0.8.0

## 0.3.1

### Patch Changes

- Updated dependencies [a6134be]
  - @openprim/util@0.7.0

## 0.3.0

### Minor Changes

- 3a099c1: Load what the next page needs when somebody points at its link, in one call: `<a href="/orders" {...usePrefetchOnIntent(ordersQuery)}>Orders</a>`. It takes the queries that the page uses, and loads nothing without a connection, on a very slow one, or for people who save data. `useOptimisticMutation` shows a change at once and takes it back when the server refuses.
  
  | Before | After |
  |---|---|
  | `const task = createQueryPreloadTask(client, ordersQuery)` and `usePrefetchOnIntent(task.key, (_client, { signal }) => task.run(signal))` | `usePrefetchOnIntent(ordersQuery)`, or a list of queries |
  | `usePrefetchOnIntent('orders', (client) => client.prefetchQuery(ordersQuery))` | `usePrefetchOnIntent(ordersQuery)` |
  | `usePrefetchOnIntent(key, () => import('./OrdersPage'))` | `usePreloadIntent(preloader, [{ key, run: () => import('./OrdersPage') }])` |
  | `useMutation(createOptimisticMutation({ queryClient, queryKey, mutationFn, apply }))` | `useOptimisticMutation({ queryKey, mutationFn, apply })` |
  | the types `PrefetchContext` and `PrefetchCallback` | gone |
  | the type `CreateOptimisticMutationOptions` | `OptimisticMutationOptions`, without `queryClient` |
  | the type `OptimisticMutationOptions` for what `createOptimisticMutation` gave back | it is what `useOptimisticMutation` takes |

### Patch Changes

- Updated dependencies [2cbe0b6]
- Updated dependencies [fa8c2af]
- Updated dependencies [516809f]
- Updated dependencies [0ceb76b]
- Updated dependencies [d46a863]
- Updated dependencies [6ec604a]
- Updated dependencies [05b6517]
- Updated dependencies [8141f96]
- Updated dependencies [5036e4d]
- Updated dependencies [382e670]
- Updated dependencies [8c5ba5a]
  - @openprim/util@0.6.0

## 0.2.4

### Patch Changes

- Updated dependencies [2458cf4]
- Updated dependencies [4a081aa]
- Updated dependencies [37b7830]
  - @openprim/util@0.5.0

## 0.2.3

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.

## 0.2.2

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/util@0.4.2

## 0.2.1

### Patch Changes

- c89de6c: `createQueryPreloadTask` no longer makes every request abortable. Before, a request it had started was aborted when the last screen using the query closed, even if the query function never read `signal`. Moving from the only screen that showed a query to another one, while a link was refreshing it, sent the request twice. Now the request is aborted then only if the query function reads `signal`, as with any TanStack query. Clearing or disposing the preloader still cancels its own work.
- Updated dependencies [b49a97e]
  - @openprim/util@0.4.1

## 0.2.0

### Minor Changes

- e60fa0c: `@openprim/query-react/persist` saves a query only when its definition says so. Breaking at the seam, released as minor: this package is pre-1.0.0.
  
  - Only a successful query with `meta: { persist: true }` is written to storage. Before, every successful query without `persist: false` was. Add the `meta` to the queries you want to keep across reloads. A host's own `shouldDehydrateQuery` still replaces the rule.
  - Mutations are no longer saved. Before, every paused mutation was, with its variables. The new option `shouldDehydrateMutation` selects the ones to save. The client's default `dehydrate` filters switch neither back on.
  - When nothing is left to save, nothing is written and the user's entry is removed.
  - Saving no longer changes the live client. Before, each save added a copy of every paused mutation, and each copy could run when the network returned.
  - A save that is under way when the host uninstalls is dropped. Before, it could be written just after `clearPersistedCache()` at sign-out.
  - The stored entry has a format version. `installPersistence` discards an entry without it, so data saved by an earlier version is not restored.
  
  At the upgrade, call `clearPersistedCache()` once per browser, before `installPersistence` (with your `keyPrefix` and `storage`, if you set them). Without it, old entries of other users in the same browser stay until those users sign in.
- 0750ee0: `@openprim/query-react/persist` keeps its limits and says when it cannot save.
  
  - `maxAgeMs` counts from when the data of a query was fetched or set. Before, every save started it again, so old data was restored for as long as something kept saving.
  - `throttleMs` is the time from a change to its save. Before, every change postponed the save, so steady changes, such as polling, could prevent it for good.
  - The new option `onError` receives what goes wrong with a save or a restore, such as a full storage. After a failed write the entry keeps only the mutations the host selected, or is removed if they do not fit either. Before, a failed write left the older entry in place and said nothing.
  - `installPersistence` no longer throws when the browser blocks `localStorage`, when reading the storage fails, or when the entry holds a pending query or has the wrong shape. A pending query is never saved, also when `shouldDehydrateQuery` accepts it.
  - `clearPersistedCache({ userId })` removes the entry of one user. Without `userId` it still removes all of them, and now throws when the storage has no `key` and `length` to find them with. Before, it did nothing.
  - `persistKeyForUser(userId, keyPrefix)` takes the prefix. Before, its answer was wrong for a host that sets one.
  - The optional peers `@tanstack/query-sync-storage-persister` and `@tanstack/react-query-persist-client` are gone. Before, importing `@openprim/query-react` failed without the first one.

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- Updated dependencies [e099997]
- Updated dependencies [de03bed]
- Updated dependencies [2a8b580]
  - @openprim/util@0.4.0

## 0.1.2

### Patch Changes

- Updated dependencies [56b13db]
- Updated dependencies [8567d13]
- Updated dependencies [987b8dd]
  - @openprim/util@0.3.0

## 0.1.1

### Patch Changes

- Updated dependencies [c4abba1]
- Updated dependencies [a92289a]
  - @openprim/util@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.2.2

#### Patch Changes

- 0851a5c: Guard optimistic rollback by the stored cache snapshot so an older failed mutation cannot overwrite newer data. Remove exact optimistic queries whose initial snapshot was absent, and start configured error invalidation before host error feedback while retaining settled reconciliation and the existing options API.

### 0.2.1

#### Patch Changes

- Updated dependencies [d265c67]
  - `util` (0.6.0)

### 0.2.0

#### Minor Changes

- ef125bd: Add dependency-free bounded preparation scheduling and native browser policy/intent bindings. Extend query-react/prefetch to use client-scoped scheduling and actual query freshness instead of a module-lifetime attempted-key Set. Include explicit query tasks, cancellation/timeout outcomes and plain browser/React consumer coverage. Existing two-argument intent hooks remain callable; later intent now correctly retries failed or stale data preparation.

#### Patch Changes

- Updated dependencies [ef125bd]
  - `util` (0.5.0)

### 0.1.0

#### Minor Changes

- 6f031c3: Publish the instant-load primitives set and prove the shipped GitHub Packages artifacts resolve for adopters.

  `ui-primitives` ships the `/virtual` entrypoint for virtualized lists.

  `query-react` ships the `persist`, `prefetch`, `optimistic`, and `broadcast` subpaths used by instant-load adoption.

  `perf-react` ships the web-vitals beacon used by the install proof harness.
