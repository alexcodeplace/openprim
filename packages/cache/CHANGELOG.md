# @openprim/cache

## 0.3.3

### Patch Changes

- Updated dependencies [2458cf4]
- Updated dependencies [4a081aa]
- Updated dependencies [37b7830]
  - @openprim/util@0.5.0

## 0.3.2

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.

## 0.3.1

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/util@0.4.2

## 0.3.0

### Minor Changes

- e099997: Add `@openprim/cache/edge`: `createEdgeCache({ store, version, deployId, bypass, keyParts, background, onFailure })` with `respond(request, render)`, which caches whole responses under a key that holds the content version, so a change of the content needs no purge. A response is stored only when its own headers allow a shared cache, for the lifetime they name; responses with `Set-Cookie`, `private`, `no-store`, `no-cache`, `Content-Encoding` or a `Vary` other than `Accept-Encoding` never are, nor is a body that ends in an error. `bypass` is required and says which requests must not use the cache. A failing store never changes an answer. `@openprim/cache/edge/cloudflare` adds `cloudflareEdge(cache, ctx)` for the Workers Cache API, and `@openprim/cache/edge/memory` adds `createMemoryEdgeStore({ maxEntries, now })` for tests and development.
  
  Add `sharedMaxAge(headers)` to `@openprim/util/http-cache-headers`: how many seconds a shared cache may keep a response, read from the headers `cacheHeaders` writes for every CDN profile, or `null` when it may not share it.
- ca2e459: Add `@openprim/cache/local`: `createLocalCache({ maxEntries, ttlMs, isFailure, now })`, a bounded, typed cache of values inside one process. `read(key, load, { ttlMs })` serves a fresh value or loads one; `peek`, `set`, `delete`, `clear` and `size` complete it. Age counts from the start of the load, a failed load is never stored, and after `delete`, `clear` or `set` a load that started earlier no longer stores its outdated answer. At the limit expired values go first, then the least recently used one. Concurrent reads of one key each load, so no request waits for a load that another request started.
- aedaaa4: Add `@openprim/cache/snapshot`: `createSnapshots({ store })` keeps answers that are derived ahead of time, so a page reads one stored value instead of running its queries. `refresh(name, derive)` takes the time before `derive` starts, and the store keeps a snapshot unless it has a later one, so a slow derivation of old data never replaces a newer result. `refreshMany` and `readMany` handle several names in one call to the store, a caller can pass its own `at`, and a failed refresh leaves the last snapshot in place. There is no expiry; `at` is returned with the value. The store is a new port, `SnapshotStore`, with `createDurableObjectSnapshotStore` in `@openprim/cache/snapshot/durable-object` for SQLite-backed and key-value-backed Durable Objects, and `createMemorySnapshotStore` in `@openprim/cache/snapshot/memory` for tests and development.

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- Updated dependencies [e099997]
- Updated dependencies [de03bed]
- Updated dependencies [2a8b580]
  - @openprim/util@0.4.0

## 0.2.0

### Minor Changes

- 9ca8a02: Add `@openprim/cache/shared`: `createSharedCache({ backend, lock })` with `getOrRefresh(key, loader, { freshSeconds, staleSeconds, lockTtlMs, waitMs })`, a read-through cache in which all server instances share one refresh of a key. A stale value is returned at once while one instance refreshes it in the background (`background` takes `ctx.waitUntil` on Workers). With nothing to serve, one instance loads and the others wait up to `waitMs` for its value, then load by themselves. If the lock or the backend fails, the call loads instead and `onFailure` receives the error. The lock is a new port, `RefreshLock`, with `createRedisRefreshLock` in `@openprim/cache/redis` and `createMemoryRefreshLock` in `@openprim/cache/memory`. `createCache` and `CacheBackend` are unchanged.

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

### 0.2.5

#### Patch Changes

- Updated dependencies [d265c67]
  - `util` (0.6.0)

### 0.2.4

#### Patch Changes

- Updated dependencies [ef125bd]
  - `util` (0.5.0)

### 0.2.3

#### Patch Changes

- 801cad3: Preserve adopter compatibility while validating the modernization against newer peer majors: Google GenAI 1/2, Cloudflare Workers types 4/5, ioredis 5/6, Postmark 4/5, and web-vitals 4-6. The implementation remains compatible with both the previous supported peer line and the newly tested line instead of forcing an unnecessary breaking peer floor.
- Updated dependencies [fd62ea1]
  - `util` (0.4.0)

### 0.2.2

#### Patch Changes

- Updated dependencies [a708afa]
  - `util` (0.3.0)

### 0.2.1

#### Patch Changes

- Updated dependencies [7d474ec]
  - `util` (0.2.0)

### 0.2.0

#### Minor Changes

- f895518: Add per-module health probes (Wave-2 CMS capability extensions): `db/health` and `cache/health`, each a `healthCheck` factory returning a `HealthCheck` (from `util/health`). `db` runs a `SELECT 1` round-trip + latency over any `Querier`; `cache` runs a set→get→del probe-key over any `CacheBackend` with a short TTL so a failed cleanup self-expires. Both NEVER throw (availability floor → `status:'down'`) and scrub a failure `detail` to a generic string (info-disclosure floor — the raw driver/backend error, which may carry a DSN/credentials, is never surfaced). `/health` is a subpath so the type-only `db` root stays import-light. mail/jobs/uploads deliberately ship no probe (no module-ownable no-op seam) — the host composes those inline against the same public `HealthCheck` interface.

#### Patch Changes

- Updated dependencies [c80eaad]
- Updated dependencies [324de71]
  - `util` (0.1.0)

### 0.1.0

#### Minor Changes

- 8e142b4: add cache (keyed value cache: get/set/del/getOrSet single-flight + memory/kv/redis backends)
