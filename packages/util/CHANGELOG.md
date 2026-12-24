# @openprim/util

## 0.5.0

### Minor Changes

- 2458cf4: Nobody is signed out by this version, except in two cases. Look at these first:
  
  - **You set `accessCookieName` in `createCustomEngine`, but keep the token in a cookie called `access_token`.** `getSession` now reads the cookie that the option names. Pass `accessCookieName: 'access_token'`, or visitors count as signed out.
  - **You wrote an engine of your own that throws for an expired token.** Return null from `verifySession` for a wrong or expired token, or throw `InvalidSessionError`. For any other error, `getSession` throws `SessionCheckError`, and these visitors see an error instead of the sign-in page.
  
  `@openprim/auth`:
  
  - `getSession` throws `SessionCheckError` when the session could not be checked, for example because the database did not answer. Answer it with a 503, and recognize it with `isSessionCheckError`. Null means that nobody is signed in.
  - `refreshCookieName` is gone. Delete it from your configuration.
  - A JWT from Better Auth, out of `/token` or the `set-auth-jwt` header, works for 15 minutes. Sessions last as long as before. **If one of your services accepts the JWT alone**, it refuses a visitor 15 minutes after the JWT was made, until your client gets the next one from `/token`. That takes no new sign-in. After a 401 from `/token`, ask `/get-session` before you send anybody to the sign-in page, because `/token` answers 401 in an outage, too. For a longer time, set `jwtExpiresInSeconds` in `createBetterAuthEngine`, for example `60 * 60 * 24` for a day.
  - A JWT that you gave out already keeps its time. To end them all, delete the rows of the table `jwks` and let your services load `/jwks` again. Nobody has to sign in again.
  - `createBetterAuthEngine` takes `rateLimit`, like `createCustomEngine`. It is asked for each sign-in with a password, from `signIn` and through `handler`.
  - `/oauth-provider`: a code that is redeemed a second time ends the token it gave. A client that sends the same code twice has to start the sign-in again.
  - `withOperatorSession` returns what your function returned, also when its session could not be deleted afterwards. Inside a transaction of yours it still throws the `cleanup` error, so that the transaction rolls back.
  
  `@openprim/db`: `withAdvisoryLock` needs a client in an open transaction, because the lock lasts as long as the transaction. Otherwise it throws `TransactionCapabilityError`. Call it inside `db.transaction` and pass `tx`.
  
  `@openprim/util`: `issueSessionCsrfToken` and `verifySessionCsrfToken` from `/csrf` make and check a token that belongs to one session. `verifyDoubleSubmit` works as before, and the README says how to use it.
- 4a081aa: `@openprim/notifications`: `notify` can send two equal events that arrive at the same moment once.
  
  - **Add `claim` and `release` to your `DedupStore` for that.** `claim` reserves an event before it is sent, and `release` gives it back when the send fails. The README has a store for Postgres that you can copy. A store with `seen` and `mark` alone works as before.
  - With `claim`, the second call gets `status: 'failed'` with `code: 'in_progress'` and `retryable: true` while the first one is sending. Another try gets `deduped`, or sends the event if the first call failed.
  - An event that went out is reported as `sent`, also when `mark` fails afterwards. You find a warning in the log then, without the recipient.
  
  `@openprim/tenancy`:
  
  - Whoever creates a team with `createMemoryTenancyStore` is its first member, with the role `owner`, and gets what that role allows. If you add the owner yourself, that still works and sets the role. If your roles have another name for it, pass `{ ownerRole: 'OWNER' }`. A test that counts the members of a new team finds one more.
  - `createTenant` throws for an empty `ownerId`, in that store and in `dbTenants`.
  - If you wrote a `TenancyStore` of your own, let `createTenant` save the owner as an active member and refuse an empty `ownerId`, and put a unique index on the slug.
  
  `@openprim/util`: `outboundFetch` has a new error code, `invalid_request`, for an address or a header that can not be sent. It is not retryable and has no `cause`. If you list all codes, add it. `readBoundedBytes` always rejects with `canceled` when its signal is aborted. The README says which addresses `outboundFetch` is for.
  
  `@openprim/ai` and `@openprim/mail`: the Google and Resend adapters don't call a request that can not be sent temporary, so it is not tried again.
- 37b7830: One place turns our errors into answers for your visitors:
  
  ```ts
  import { errorResponse } from '@openprim/util/errors'
  
  app.onError((error) => errorResponse(error, texts))
  ```
  
  - Every answer has the same shape: `{ error: { code, message, fields: [{ field, code, message }] } }`.
  - `texts` is your own list from code to text. Visitors never read our messages.
  - Each error that a visitor may know about has its status now. Everything else is a 500 without details.
  - `publicError(error)` gives you the code, the status and the fields if you write the answer yourself.
  
  Your own checks, such as `isOrderNotFoundError`, work as before.

## 0.4.2

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.

## 0.4.1

### Patch Changes

- b49a97e: `@openprim/util` installs without other packages. The HTML parser that `renderHtml` uses ships inside it, with its licences in `THIRD_PARTY_LICENSES.txt`.

## 0.4.0

### Minor Changes

- e099997: Add `@openprim/cache/edge`: `createEdgeCache({ store, version, deployId, bypass, keyParts, background, onFailure })` with `respond(request, render)`, which caches whole responses under a key that holds the content version, so a change of the content needs no purge. A response is stored only when its own headers allow a shared cache, for the lifetime they name; responses with `Set-Cookie`, `private`, `no-store`, `no-cache`, `Content-Encoding` or a `Vary` other than `Accept-Encoding` never are, nor is a body that ends in an error. `bypass` is required and says which requests must not use the cache. A failing store never changes an answer. `@openprim/cache/edge/cloudflare` adds `cloudflareEdge(cache, ctx)` for the Workers Cache API, and `@openprim/cache/edge/memory` adds `createMemoryEdgeStore({ maxEntries, now })` for tests and development.
  
  Add `sharedMaxAge(headers)` to `@openprim/util/http-cache-headers`: how many seconds a shared cache may keep a response, read from the headers `cacheHeaders` writes for every CDN profile, or `null` when it may not share it.
- 2a8b580: Add `@openprim/util/preload/document`: `createDocumentPreload({ prefetch, nonce })` makes tasks for the `@openprim/util/preload` scheduler that get the document behind a registered link, and that page's main image, before the click. Where the browser supports speculation rules, the link is marked and one static rule prefetches marked links; its text is the constant `SPECULATION_RULES`, so a Content-Security-Policy can allow it by hash. Elsewhere the optional `prefetch(href, signal)` is called. Other origins, the current page, downloads and links that open elsewhere are skipped. `createImagePreloadTask(image)` prepares an image of the current page.

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.

## 0.3.0

### Minor Changes

- 56b13db: Add `@openprim/util/budget`: `createBudget({ scope, limits })` caps how many costly actions (database connections, storage writes, mails, outside calls) one request or job may make. `charge(resource, amount)` counts before the action or throws `BudgetExceededError` and counts nothing; `run` charges and then calls the action; `used`, `remaining` and `snapshot` read the counts. Resource names are inferred from the limits, and an unknown resource or an amount that is not a positive safe integer throws instead of passing. Counting is synchronous and in memory, so concurrent work in one request cannot pass the limit.
- 8567d13: Add `@openprim/util/outbound-fetch`: one outbound request with `redirect: 'manual'` (Cloudflare Workers refuse `redirect: 'error'` with a TypeError before any request), any 3xx or opaque redirect turned into `OutboundFetchError('redirect')` without following it, an optional request deadline (ended when the response arrives) and caller signal, bounded body reads with their own deadline (`remainingMs` gives what is left of a budget), deadlines that hold against a transport ignoring its signal and are refused above 2^31 - 1 ms (`OUTBOUND_MAX_TIMEOUT_MS`), typed `network` / `deadline` / `canceled` failures, an injectable fetch, and bounded body reads (16 MiB by default). The Google adapter (models.list and generateContent), the Resend adapter, the PayPal payout, subscription and refund requests and the Morning document reader now send through it, so they work inside Workers; before, every one of their requests failed there. The Google adapter also maps an HTTP 400 naming an invalid key (reason `API_KEY_INVALID` or "API key not valid") to `AuthError`, and a redirect to `FatalError`. A redirect answer to Resend is a non-retryable `MailProviderError`.
- 987b8dd: Add `@openprim/util/visible-poll`: `createVisiblePoll(run, { intervalMs, immediate, onError })` calls `run` at an interval only while the browser tab is shown and never overlaps itself. A run that comes due in a hidden tab happens once when the tab is shown. The handle has `refresh()` (run now, or share the run in flight) and `stop()` (final, aborts a run in flight). A failed run goes to `onError` and polling goes on. Without a `document` the poll is inert, and an `intervalMs` that is not positive and finite or is above 2^31 - 1 ms is a `RangeError`.

## 0.2.0

### Minor Changes

- c4abba1: Add `@openprim/util/template` for plain text and HTML messages. Plain-text consumers can import `render` directly from `@openprim/util/template/text`. `renderHtml` escapes `{{key}}` values in ordinary HTML text. Slots inside markup syntax, attributes or special HTML contexts raise `HtmlTemplateContextError` with code `UNSAFE_HTML_TEMPLATE_CONTEXT`. `@openprim/mail` and `@openprim/notifications` re-export both renderers.

  `notify` now escapes text slots in `template.html` and rejects invalid slot positions before delivery. Hosts that previously interpolated attributes, such as `href`, should use a context-aware renderer and pass the finished HTML. Subjects and text bodies continue to use plain-text interpolation. Both renderers use only own data properties.

### Patch Changes

- a92289a: Every export of these packages now also has a `"default"` condition pointing at the same ESM file as `"import"`. CommonJS-based loaders, such as the one drizzle-kit uses to read schema files, can now resolve them (with only `"import"` they failed with `ERR_PACKAGE_PATH_NOT_EXPORTED`). ESM consumers are unaffected.

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.6.0

#### Minor Changes

- d265c67: Share the existing bounded relative URL boundary and support safe same-origin payment continuations without allowing absolute HTTP redirects.

### 0.5.0

#### Minor Changes

- ef125bd: Add dependency-free bounded preparation scheduling and native browser policy/intent bindings. Extend query-react/prefetch to use client-scoped scheduling and actual query freshness instead of a module-lifetime attempted-key Set. Include explicit query tasks, cancellation/timeout outcomes and plain browser/React consumer coverage. Existing two-argument intent hooks remain callable; later intent now correctly retries failed or stale data preparation.

### 0.4.0

#### Minor Changes

- fd62ea1: Add the framework-neutral shared realtime browser client, make the React package a binding over that client, and add typed config, structured logger, transport-neutral error reporter, and atomic-store idempotency utility capabilities.

### 0.3.0

#### Minor Changes

- a708afa: Publish `http-cache-headers` leaf (`cacheHeaders`, `etagFrom`, `notModified`, `CacheHeaderError`) under `./http-cache-headers` subpath. #86 shipped no changeset; registry 0.2.0 predates the leaf.

### 0.2.0

#### Minor Changes

- 7d474ec: Add the `./memo` seam: a bounded LRU `memoize` with a stable, key-order-insensitive default key — the R3 hard-floor fix for unbounded request-keyed native memoization. `i18n` formatter/plural caches migrate onto it (swap-survival, no public API change).

### 0.1.0

#### Minor Changes

- c80eaad: Add `hmacSign`/`hmacVerify` to `util/crypto` — HMAC-SHA-256 over Web-Crypto, URL-safe base64 signatures, constant-time verify via `timingSafeEqual`. Fail-closed: signing throws on an empty secret, verify returns false (never throws). Backs signed time-trap tokens (forms anti-spam) and any signed-token need.
- 324de71: Add Wave-2 CMS capability leaves (zero-dep, web-standard): `util/health` (`HealthCheck`/`HealthResult` contract + `aggregateHealth` — settled, never-throws availability floor, worst-status rollup; a _thrown_ check is scrubbed to a generic `detail:'check failed'` so a host-composed probe cannot leak a provider secret — info-disclosure floor), `util/maintenance` (`maintenanceGuard` pure verdict with a non-negotiable `admin`/`owner` operator-escape hard floor), and the root `errorCopy`/`DEFAULT_ERROR_COPY` host-overridable error-page copy map (always resolves, 500 fallback).

### 0.0.1

#### Patch Changes

- d72b1ba: Initial publish — first versioned release.
