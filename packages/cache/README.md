# @openprim/cache

More on the package page: [openprim.net/packages/cache](https://openprim.net/packages/cache)

```sh
npm install @openprim/cache
```

`@openprim/cache/redis` also needs `ioredis`. The others need nothing else.

Read-through caching over a backend you choose. A backend stores strings; the caches on top of it handle JSON, expiry and
concurrent loads.

| Import | What it has |
| --- | --- |
| `@openprim/cache` | `createCache(backend)` with `get`, `set`, `del` and `getOrSet`; the `CacheBackend` interface; `namespace` |
| `@openprim/cache/local` | `createLocalCache`: a small, bounded cache of values inside one process, with expiry and without a backend |
| `@openprim/cache/shared` | `createSharedCache`: one refresh shared by many server instances, with stale serving; the `RefreshLock` interface |
| `@openprim/cache/snapshot` | `createSnapshots`: answers derived ahead of time and kept, where an older result never replaces a newer one; the stores are `/snapshot/durable-object` and `/snapshot/memory` |
| `@openprim/cache/edge` | `createEdgeCache`: whole pages under a key that holds the content version; stores in `/edge/cloudflare` (Workers Cache API) and `/edge/memory` |
| `@openprim/cache/redis` | `redisCache(redis)`, a finished cache, and `sharedRedis(redis)` for `createSharedCache` (peer: `ioredis`) |
| `@openprim/cache/kv` | `kvCache(env.KV)`, a finished cache in Cloudflare KV |
| `@openprim/cache/memory` | `createMemoryBackend`, `createMemoryRefreshLock`, for one process: tests and development |
| `@openprim/cache/health` | `cacheHealth(cache)` for your [health page](https://openprim.net/packages/util): writes a value, reads it and deletes it |

## Values inside one process

Settings, a feature flag or a key set that every request asks for can stay in memory for a short time. `createLocalCache` has a
limit and an expiry, and it never stores a failure:

```ts
import { createLocalCache } from '@openprim/cache/local'

interface Settings { theme: string }
const stored = new Map<string, Settings>([['acme', { theme: 'light' }]]) // your database

// Once per process, at module scope.
const settings = createLocalCache<Settings>({
  maxEntries: 500, // then the least recently used value goes first
  ttlMs: 30_000, // the oldest answer that may be served
})

const readSettings = (tenantId: string) => settings.read(tenantId, async () => stored.get(tenantId) ?? { theme: 'light' })
console.log(await readSettings('acme')) // { theme: 'light' }

stored.set('acme', { theme: 'dark' })
settings.delete('acme') // a load that is running now will not store the old settings
console.log(await readSettings('acme')) // { theme: 'dark' }
```

`createCache(createMemoryBackend())` instead keeps JSON strings behind an async interface, without a limit. `memoize` in
`@openprim/util/memo` has a limit but no expiry, and it keeps a rejected promise like any other result.

- **Everyone the process serves shares this cache.** A value that belongs to one user or tenant needs that user or tenant in
  its key, or someone else gets it.
- **Values are held by reference.** Callers must not change them. Store plain data, not a `Response`, a stream or a connection.
- **Age counts from the start of the load**, because the answer can be that old. An answer that takes `ttlMs` or longer is not
  stored.
- **`{ ttlMs }` on `read` or `set` can only shorten.** A `read` with it also gets no value older than that. A number above the
  cache's own is a `RangeError`, before anything is served or loaded.
- **Failures are not stored.** The error of a load reaches its caller, and an answer that the `isFailure` option names is
  returned. A value that is still fresh stays.
- **After `delete`, `clear` or `set`, a load that started earlier no longer stores its answer.** This holds in one process:
  other instances serve their own value until it expires.
- **`undefined` is not stored.** Return `null` to cache "nothing there". `peek(key)` returns `undefined` when it has no value.
- **`set` is for a value you have now**, such as one you just wrote. Load the others through `read`, which knows when the load
  started.
- **Concurrent reads of one key each load.** On Cloudflare Workers,
  [I/O objects created in the context of one request handler cannot be accessed from a different request's handler](https://developers.cloudflare.com/workers/observability/errors/#cannot-perform-io-on-behalf-of-a-different-request),
  so no request here waits for a load that another one started. On a server without that rule, `createCache(backend).getOrSet`
  joins concurrent callers.
- **A clock that steps back empties the cache**, because no age is known any more. A step between two calls can go unnoticed.
  Where that matters, pass a clock that never steps back, such as `now: () => performance.now()` in Node.

## One refresh for many instances

`getOrSet` joins concurrent callers inside one process. With N server instances, an expired entry still means N calls
upstream. `createSharedCache` adds a lock that all instances share, so one of them loads and the others use its value:

```ts
import { createSharedCache } from '@openprim/cache/shared'
import { sharedRedis } from '@openprim/cache/redis'

const cache = createSharedCache({
  ...sharedRedis(redis),
  namespace: 'reports:v1',
  onFailure: ({ operation, key, error }) => logger.warn({ operation, key, error }, 'shared cache'),
})

const report = await cache.getOrRefresh('monthly', () => buildReport(), {
  freshSeconds: 60, // served as it is
  staleSeconds: 600, // then served for this much longer while one instance refreshes it
  lockTtlMs: 30_000, // above the longest normal run of the loader
  waitMs: 5_000, // with nothing to serve, wait this long for another instance's value
})
```

| Stored value | What a caller gets |
| --- | --- |
| Younger than `freshSeconds` | The value |
| Older, by less than `staleSeconds` | The old value at once; one instance refreshes it in the background |
| Missing, older than that, or not readable | The instance with the lock loads. The others wait up to `waitMs` for its value, then load by themselves |

The lock saves work and is not needed for a correct answer. When the lock or the backend fails, the call loads instead, and
`onFailure` receives the error. A loader that throws frees the lock and rejects its callers; in the background, the old value
stays, `onFailure` receives the error, and the next read tries again.

- **All four policy numbers are required**, as whole numbers. Age counts from the end of the load, as a TTL does. Instances
  compare it with their own clocks, so keep the clocks in sync.
- **Use the same loader and policy for a key everywhere.** Concurrent callers in one process get the result of the first one's.
- **Set `lockTtlMs` above the loader's longest normal run.** When a holder outlives its lock, a second instance loads too,
  and the last one to finish decides the stored value.
- **Values go through JSON.** The caller whose loader ran gets the loader's own value, the others the parsed copy. `undefined`
  is not stored and removes the entry, so every instance asks again; return `null` to cache "nothing there".
- **The backend's TTL is `freshSeconds + staleSeconds`.** Entries have their own key prefix and format, so they never mix with
  `getOrSet` values under the same key.
- **"Fails" means the call rejects.** There is no timeout around the backend, the lock or the loader. An ioredis client queues
  commands while it reconnects, so set `commandTimeout` or a low `maxRetriesPerRequest` to fail fast.

### Cloudflare Workers

Work that is still running after the response is cut off, so pass `waitUntil`. It belongs to one request, so create the cache
in the request; the shared lock does the work across requests:

```ts
const cache = createSharedCache({ backend, lock, background: (refresh) => ctx.waitUntil(refresh) })
```

Without `background` the refresh just keeps running, which is right for a long-lived process such as a Node server.

There is no lock for Cloudflare KV. KV has no atomic conditional write, and a write can take 60 seconds or more to be seen in
other locations, so two instances would both believe they hold the lock. Use Redis, or implement `RefreshLock` on a strongly
consistent store such as a Durable Object.

KV can still be the value backend, with two limits. It refuses a TTL under 60 seconds, so `freshSeconds + staleSeconds` must be
at least 60: a lower sum is not raised for you, every write fails and nothing is cached, which only `onFailure` shows. And
other locations see a new value late: while a location still sees the old entry, or none, its instances can take the free lock
and load again. Expect about one load per location, possibly more, instead of one for all.

### Your own lock

```ts
interface RefreshLock {
  acquire(key: string, token: string, ttlMs: number): Promise<boolean>
  release(key: string, token: string): Promise<void>
}
```

`acquire` must be atomic, the lock must always expire after `ttlMs`, and `release` must remove it only while it still holds
`token`, in one step. Otherwise a slow holder could free the lock of the next one.

## Answers derived ahead of time

With a TTL, the first visitor after it expires waits for all the queries of the page. A snapshot is derived when its source
changes, and kept, so a page reads one stored value:

```ts
import { createSnapshots } from '@openprim/cache/snapshot'

const snapshots = createSnapshots({ store }) // a store from the sections below

// Where the data changes, after the commit:
await snapshots.refresh('home', () => deriveHome())

// In the page:
const home = await snapshots.read<Home>('home') // { at, value }, or undefined before the first refresh
```

- **An older result never replaces a newer one.** `at`, the time of a snapshot, is taken before `derive` starts, and the store
  keeps a snapshot unless the one it has is later. So a slow derivation that read old data cannot overwrite a faster one that
  read newer data. It resolves with `kept: false`.
- **There is no expiry.** A snapshot stays until a later one replaces it. `at` tells you its age, and what is too old is your
  decision. Nothing refreshes it for you: call `refresh` where the data changes, or from a scheduled job.
- **A failed refresh changes nothing.** When `derive` throws, the last snapshot stays and you get the error. A value JSON cannot
  hold, such as `undefined`, is a `TypeError`; return `null` for "nothing there".
- **Values go through JSON**, and `refresh` returns the parsed copy, the same value a reader gets. A `Date` becomes a string.

Several names can share one derivation and one call to the store:

```ts
await snapshots.refreshMany(['home', 'menu'], async () => ({ home: await deriveHome(), menu: await deriveMenu() }))
const { home, menu } = await snapshots.readMany<{ home: Home; menu: Menu }>(['home', 'menu'])
```

`derive` must return exactly the names you listed. When one is missing, `undefined` or extra, the call is a `TypeError` and none
is kept.

| | `@openprim/cache/shared` | `@openprim/cache/snapshot` |
| --- | --- | --- |
| Who derives the value | A reader that finds it missing or old | The writer or a job, before anyone reads |
| How long it stays | `freshSeconds + staleSeconds` | Until a later one replaces it |
| Two at the same time | A lock lets one of them load | Both run, and the later `at` stays |

### When to pass your own `at`

The default is `Date.now()`, which orders the refreshes of one machine. Several writers have several clocks. One that runs ahead
gives old data a late time, and the others cannot replace it until their clocks pass it. If the source has a number that grows
with each commit, use that:

```ts
const at = await readCommitNumber()
await snapshots.refresh('home', () => deriveHome(), { at })
```

Read the number before the data, or in the same database snapshot as the data. Do not mix the two kinds for one name: a time in
milliseconds is later than any small number, so to change over, use a new name.

### Snapshots in a Durable Object

`durableObjectSnapshots(ctx.storage)` is the store inside the object. Expose its two methods, and the object's stub is
a store for your Worker:

```ts
import { DurableObject } from 'cloudflare:workers'
import { createSnapshots, type SnapshotEntry, type SnapshotStore } from '@openprim/cache/snapshot'
import { durableObjectSnapshots } from '@openprim/cache/snapshot/durable-object'

export class SnapshotObject extends DurableObject<Env> implements SnapshotStore {
  private readonly snapshots = durableObjectSnapshots(this.ctx.storage)

  keep(entries: readonly SnapshotEntry[]) {
    return this.snapshots.keep(entries)
  }

  read(names: readonly string[]) {
    return this.snapshots.read(names)
  }
}

interface Env {
  SNAPSHOTS: DurableObjectNamespace<SnapshotObject>
}

export default {
  async fetch(_request, env) {
    const snapshots = createSnapshots({ store: env.SNAPSHOTS.getByName('snapshots') })
    const home = (await snapshots.read<Home>('home')) ?? (await snapshots.refresh('home', () => deriveHome()))
    return Response.json(home.value)
  },
} satisfies ExportedHandler<Env>
```

```jsonc
// wrangler.jsonc
{
  "durable_objects": { "bindings": [{ "name": "SNAPSHOTS", "class_name": "SnapshotObject" }] },
  "exports": { "SnapshotObject": { "type": "durable-object", "storage": "sqlite" } }
}
```

- **Use one object for all snapshots**, always by the same name. Names in different objects cannot be read or kept together.
- **Each call to the stub is [one billed request](https://developers.cloudflare.com/durable-objects/platform/pricing/)**, for one
  name or for hundreds, so prefer `refreshMany` and `readMany`. The storage itself is billed per name.
- **A call is atomic for any number of names.** The storage takes 128 keys at a time, so a larger call uses several groups in one
  transaction. If one fails, nothing of the call is kept.
- **Any object will do**, SQLite-backed or key-value-backed, also one that does other work: the store uses only keys that start
  with `openprim:snapshot:`.
- **[Cloudflare's limits](https://developers.cloudflare.com/durable-objects/platform/limits/) apply**: 8 MB for a name and its value
  on SQLite, 128 KiB for a value and 2 KiB for a key on key-value storage,
  [32 MiB for one call](https://developers.cloudflare.com/workers/runtime-apis/rpc/#limitations), and a soft limit of 1,000
  requests per second for one object. Above that rate, put a short-lived cache in front of the reads.

There is no store for Cloudflare KV: it has no atomic conditional write, so an older result could overwrite a newer one.

### Tests, development and your own store

`createMemorySnapshotStore()` from `@openprim/cache/snapshot/memory` keeps snapshots in one process and copies them in and out, as
a real store does. For another database, implement the port:

```ts
interface SnapshotStore {
  keep(entries: readonly SnapshotEntry[]): Promise<readonly string[]> // { name, at, value }, with value as JSON text
  read(names: readonly string[]): Promise<readonly SnapshotEntry[]>
}
```

`keep` replaces a stored entry unless its `at` is later, and returns the names it kept. The comparison and the write must be one
atomic operation for the whole call. A separate read and write would let another writer in between them.

## Whole pages at the edge

A public page that is rendered for every visitor costs a render and its database reads each time. `createEdgeCache` keeps the
finished response. Its key holds the version of the content, so after a change the next visitor gets a new render and nothing
has to be purged. On Cloudflare Workers:

```ts
import { createEdgeCache } from '@openprim/cache/edge'
import { cloudflareEdge } from '@openprim/cache/edge/cloudflare'

export default {
  async fetch(request, env, ctx) {
    const edge = createEdgeCache({
      ...cloudflareEdge(caches.default, ctx), // the store, and waitUntil for the write
      version: () => readContentVersion(env), // null when it cannot be told
      deployId: env.CF_VERSION_METADATA.id, // the version metadata binding
      bypass: (request) => hasSession(request) || isPreview(request) || isAdminPath(request),
      keyParts: (request) => ({ tenant: tenantOf(request), day: today() }),
      onFailure: ({ operation, url, error }) => console.error('edge cache', operation, url, error),
    })
    return edge.respond(request, () => renderPage(request, env))
  },
}
```

A page is stored only when it says that it may be shared, and for as long as it says. There is no other lifetime to set:

```ts
import { cacheHeaders } from '@openprim/util/http-cache-headers'

return new Response(html, {
  headers: { 'content-type': 'text/html; charset=utf-8', ...cacheHeaders({ cdn: { maxAge: 3600 } }) },
})
```

`s-maxage`, or `public` with `max-age`, in `Cache-Control` works too.

| Never stored | Why |
| --- | --- |
| No shared lifetime, or `private`, `no-store` or `no-cache` in `Cache-Control` or a CDN header | The page did not opt in, or refuses |
| A status other than 200, 301, 308, 404 or 410 | The others depend on the visitor or the moment |
| `Set-Cookie` | It belongs to one visitor |
| `Vary` with anything but `Accept-Encoding`, or any `Content-Encoding` | The key covers no request header |
| A body that ends in an error | It is not the whole page |

HEAD and every other method, `Range` requests and requests with `Authorization` go straight to `render`.

What the host must get right:

- **`bypass` must catch every request whose page is for one visitor.** Only an answer of `false` lets a request use the cache; a
  throw does not.
- **`keyParts` must name everything else the page depends on** and that is not in the URL: tenant, language, calendar day. For a
  page negotiated by a header, put the negotiated value here, leave that name out of the `Vary` of the rendered response, and
  add it to a copy of the answer of `respond`, for the caches after this one.
- **Every change must give a `version` that was never used before**, such as a counter or a random id. A page whose content
  changed during its render is stored under the old version. A hash of the content brings that version back when the change is
  undone, and a coarse timestamp gives two changes the same one, and then that page is served.
- **`render` must see content at least as new as `version`.** The version is read first, so content that changes during a render
  is stored under the old version. But if the render reads a replica that is behind the version, the old content is stored
  under the new version, and stays for its whole lifetime.
- **A page with a value made for one response must not opt in**, for example a CSP nonce or a CSRF token.
- **No other shared cache may keep these pages in front of this one.** Visitors get the page's own headers, CDN header included,
  so such a cache would store the page too, without the version and without asking `bypass`. Browsers do not know the version
  either: `cacheHeaders` with only a `cdn` block makes them ask every time.

When `match` fails the page is rendered, and when `put` fails the answer does not change. `onFailure` receives both, and also a
throw of `bypass`, `version` or `keyParts`. The calls have no timeout.

`background` receives the store write, so the visitor reads the page while it is still being rendered. Without it `respond`
waits for the whole page and its write, which is right on every runtime but slower for the visitor who gets the miss. In both
cases the copy is held in memory until the page is complete, so this is for pages and not for large downloads.

Every miss renders: visitors who miss at the same time do not wait for one render. A hit answers with the whole page also when
the visitor sent `If-None-Match`.

### On Cloudflare

- Entries belong to one data centre and are not replicated: each data centre renders its own copy. Tiered caching does not
  apply.
- `put` resolves whether or not the page was stored, for example when it is too large. `onFailure` cannot see that.
- Cloudflare documents working cache operations for Workers on custom domains and for Pages functions, and none in the
  dashboard editor and the Playground. It does not say so for `workers.dev` addresses: check before you rely on one.
- Do not switch on [Workers Caching](https://developers.cloudflare.com/workers/cache/) for the same entrypoint. It answers
  before the Worker runs, from the same headers, so it knows neither the version nor `bypass`.
- Purging by tag does not reach these entries: the store sees only the lifetime. Change the version instead.

### Other stores

`createMemoryEdgeStore({ maxEntries, now })` from `@openprim/cache/edge/memory` keeps pages in one process, for tests and
development. It bounds their number, not their size. For another provider implement `EdgeStore`:

```ts
interface EdgeStore {
  match(key: Request): Promise<Response | undefined>
  put(key: Request, response: Response): Promise<void>
}
```

`put` gets a complete response whose `Cache-Control: s-maxage` says how long it may be kept. `match` must return its headers and
body unchanged; added headers are ignored. An entry is served only for the exact key it was stored under, so a store that
mixes up two keys causes a miss and not a wrong page.
