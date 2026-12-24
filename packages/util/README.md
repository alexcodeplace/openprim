# Utility leaves

Small helpers for a web app in TypeScript, each with an import of its own. They encrypt secrets for your database, count how often one visitor may ask, refuse requests from other websites, and answer a health check.

More on the package page: [openprim.net/packages/util](https://openprim.net/packages/util)

```sh
npm install @openprim/util
```

## Errors your visitors may read

`@openprim/util/errors` turns our errors into answers, in one place for all your routes:

```ts
import { errorResponse } from '@openprim/util/errors'

const texts = {
  ORDER_NOT_FOUND: 'We can not find this order.',
  ORDER_VALIDATION: 'Please check the form.',
  'ORDER_VALIDATION.email': 'Please enter your email.',
  AUTH_SESSION_CHECK_FAILED: 'Please try again in a moment.', // the database did not answer, and nobody is signed out
  INTERNAL: 'Something went wrong. Please try again.',
}

app.onError((error) => errorResponse(error, texts))
// 422 { "error": { "code": "ORDER_VALIDATION", "message": "Please check the form.",
//   "fields": [{ "field": "email", "code": "ORDER_VALIDATION", "message": "Please enter your email." }] } }
```

- **Visitors read your texts, never our messages.** A code without a text gets the one for `INTERNAL`.
- Each error of our packages that a visitor may know about has its code and status in its class. Everything else is a 500 without
  details.
- Every error from 500 up goes to `console.error`, or to your own function: `errorResponse(error, texts, { report })`.
- Pass the headers that you gave to `auth.require`: `errorResponse(error, texts, { answer })`. They can hold the cookies of a renewed
  sign-in, and those have to reach the browser with an error too. When they let a cache keep the page, the error still goes out with `no-store`.
- `publicError(error)` returns `{ code, status, fields }`, or null, if you want to write the answer yourself. Keep your own check
  where you have more to say, such as how much is left.
- Your own errors can do the same:

```ts
class TableTaken extends Error {
  get publicError() { return { code: 'TABLE_TAKEN', status: 409 } }
}
```

OAuth routes need the shape of the OAuth standard, so their errors are not in.

## Who may do what

Every package takes the same description of who does something:

```ts
import { assertCan, can, system, type Actor } from '@openprim/util/actor'

const actor: Actor = { userId: 'ann', capabilities: ['orders.read'], tenantId: 'acme' } // auth.require gives you one

can(actor, 'orders.manage')       // false
assertCan(actor, 'orders.manage') // throws PermissionDeniedError, a 403

await publish(db, system, id)     // your own webhook or timer: it may do everything
```

`system` is recognised by a mark that no text can hold. So an actor that you build from JSON is never the system, whatever it says.

## Several calls at one address

The routes of our screens are built with this, such as `handleInbox`. Yours can be, too:

```ts
import { handleCalls, openRead, text, write } from '@openprim/util/calls'

// the server, in Astro, Hono or a Worker
export const ALL = ({ request }) =>
  handleCalls(request, { origin: 'https://app.example.com', actor: (answer) => auth.getSession(request, answer) }, {
    notes: openRead({}, () => listNotes(db)),
    saveNote: write({ id: text, body: text }, ({ id, body }, actor) => saveNote(db, actor, id, body)),
  })
```

```ts
import { httpCalls } from '@openprim/util/calls/browser'

const notes = httpCalls('/api/notes', { dates: ['savedAt'] })
await notes.write('saveNote', { id, body })
const items = await notes.read<Note[]>('notes')
```

- **`read` and `write` need somebody who is signed in.** With `openRead` and `openWrite` the actor can be `null`, so give
  `actor` a function that returns `null` for a visitor. `auth.require` throws instead, which fits when nobody but your editors uses the address. Whether this person may do it is
  still for your function to ask, with `assertCan`.
- **A `write` from another website is refused,** and never runs by `GET`.
- **Programs can call, too.** With `key: (key) => keyActor(keys, key)` a request with `Authorization: Bearer <key>` belongs to that API key.
  It may come from anywhere, and its cookies count for nothing. So take who it is from the `actor` that your function gets, and never from the
  cookies of the request. `keyActor` is from `@openprim/auth`, or write your own function. It gets everything that comes as `Bearer`, also a
  key of `auth.keys` or a session token, if your app takes those. A key that doesn't work gets `INVALID_KEY`, and a program that sent none gets `KEY_MISSING`.
- **Every value is checked:** `text`, `number`, `flag`, `date`, `oneOf('a', 'b')`, `listOf(text)`, `shape({ … })`, `maybe(…)` for what can be left out and
  `orNull(…)`. What you did not name does not reach your function. `object` lets everything in it through, so check it yourself.
- **`actor` gets the headers of the answer,** so that a renewed sign-in reaches the browser, also with an error.
- **The browser gets an `HttpError`** with `code`, `status`, `message` and `fields`. It takes only answers of `handleCalls`, so a sign-in page that
  answers instead does not count as done.
- For a route of any other shape, `askJson(url, init)` reads the answer and the error in the same way.

## Ask your own routes

`httpJson` is `fetch` for the routes of your app: it sends and reads JSON with the visitor's session, and throws one kind of error.

```ts
import { httpJson } from '@openprim/util/calls/browser'

const api = httpJson('/api') // once per app

const page = await api.get<Page>('/orders', { query: { status: 'open', cursor } })
await api.put('/settings', { key, value })
```

- **There is `get`, `post`, `put`, `patch` and `delete`.** What is `null` or `undefined` in `query` is left out.
- **An `HttpError` has the `message` for the person in front of the screen,** and `code`, `status` and `fields` for your code. It reads what
  `errorResponse` sends. When no answer comes it has a text of its own: `httpJson('/api', { noAnswer: 'Are you online?' })`.
- **Dates arrive as text,** because JSON has none. Name them once, and you get a `Date`: `httpJson('/api', { dates: ['createdAt'] })`.
- **`parse` checks an answer** where that matters: `api.get('/dashboard', { parse: readDashboard })`.

## Load something in React

```tsx
import { useCall, useList, useLoad, type Page } from '@openprim/util/react'

function Order({ id }: { id: string }) {
  const { data: order, loading, error, reload } = useLoad((signal) => api.get<Order>(`/orders/${id}`, { signal }), [id])
  const { run: cancel, pending } = useCall(async () => { await api.post(`/orders/${id}/cancel`); reload() })
  if (error) return <p role="alert">{error.message}</p>
  if (loading || !order) return <p>Loading…</p>
  return <button disabled={pending} onClick={() => void cancel()}>Cancel order {order.number}</button>
}

function Orders() {
  const { items, hasMore, loadMore, loadingMore } = useList(({ cursor, signal }) => api.get<Page<Order>>('/orders', { query: { cursor }, signal }))
  return (
    <>
      <ul>{items.map((order) => <li key={order.id}>{order.number}</li>)}</ul>
      {hasMore && <button disabled={loadingMore} onClick={() => void loadMore()}>Show more</button>}
    </>
  )
}
```

- **`useLoad(load, deps)`** loads again when one of `deps` changes, and drops a late answer for the old ones. `data` stays while you
  `reload()`, also when that fails. For other `deps` it goes at once, so nobody sees the old order below the new number. `{ keepData: true }` keeps
  it while the new one loads, for example for a list below a search field.
- **`{ client }`** as third argument of both says who answers. With another client the old data goes at once, also with `keepData`. Make it once, outside
  your components: one that is new in every render ends in an error that says so.
- **`useList(load, deps)`** wants pages of `{ items, nextCursor }`, with `null` at the end. Other `deps` start with an empty list. `setItems` changes them in the browser, for example
  after a delete.
- **`useCall(call)`** runs something, and says that it runs and what went wrong. An error shows up once: in `error` when your screen uses it, and nobody
  has to catch it then. Otherwise it goes to whoever waits for the call, and to the browser when nobody does. `useCall(call, [id])` starts anew for another `id`.
- **`{ initialData }`** is what your server has loaded already. Then the browser asks only after `reload()`.

`QueryBoundary` and `DataTable` of `@openprim/ui-primitives` take what `useLoad` and `useList` give back.

## How often one visitor may do something

```ts
import { limitVisitors } from '@openprim/util/rate-limit'

// Cloudflare's rate limiter as it is, or dbRateLimit(db, { name: 'visitors', limit: 100, seconds: 600 }) from @openprim/db/rate-limit
const visitorLimit = limitVisitors(env.VISITOR_LIMITER, (request) => request.headers.get('cf-connecting-ip'))

await visitorLimit.check(request, 'contact') // throws RateLimitedError, a 429 in errorResponse
```

Our packages take it as `visitorLimit` wherever anybody can ask for something: `createCustomAuth`, `createBetterAuth`, `handleAuth` and `uploads.receive`.

- **An IPv6 visitor is counted by the network,** the first 64 bits. One home or server has all addresses in it, and could take a new one for every request.
- **Take the address from a header that your host sets,** and not from one that anybody can send, such as `x-forwarded-for` without a proxy of yours in front.
- **`x-forwarded-for` can be a list,** and a visitor can write its beginning. Behind one proxy of yours that adds to it, take the last one:
  `(request) => request.headers.get('x-forwarded-for')?.split(',').at(-1)`. Behind two, the last one is the address of your first proxy, and all visitors
  would count as one: take `at(-2)`.
- **Requests without an address that can be read count together,** as one visitor. So a wrong header refuses too many, and does not switch the limit off.
- **Give it a higher number than a limit for one email or account.** A whole office can share one address, and an email belongs to one person.

[Rate limiting without Redis, for Next.js and Hono](https://openprim.net/guides/rate-limiting-without-redis-nextjs-hono) has one limit for each visitor and one for each account.

## A health page

```ts
import { handleHealth } from '@openprim/util/health'
import { dbHealth } from '@openprim/db/health'
import { cacheHealth } from '@openprim/cache/health'

app.get('/health', () => handleHealth([
  dbHealth(db),
  cacheHealth(cache),
  { name: 'search', check: async () => { await search.ping() } }, // your own: it throws when something is wrong
]))
// 503 { "status": "down", "checks": [{ "name": "db", "status": "down", "detail": "check failed", "latencyMs": 12 }, …] }
```

The answer is 200, or 503 when something is down. A check that takes longer than 5 seconds is down too, or longer than your `{ timeoutMs }`. When
something is only slow or not needed for everything, return `{ status: 'degraded', detail: 'search is slow' }`: the answer stays 200. The text of an
error is never shown. For a page of your own, `aggregateHealth(checks)` gives you the same as an object.

## Secrets in your database

`createSecretBox` keeps something that you need again, such as the API key of a customer, so that somebody who reads the table can't use it:

```ts
import { createSecretBox } from '@openprim/util/crypto'

const box = createSecretBox({ current: 'v1', keys: { v1: env.SECRET_KEY } }) // openssl rand -base64 32

const stored = await box.seal(apiKey, { for: `connection:${id}` }) // v1.… , one text for one column
const apiKey = await box.open(stored, { for: `connection:${id}` })
```

- `for` says what the secret belongs to. Only the same text opens it, so nobody can copy it into a row of their own and use it there.
- Keep the key outside the database. Without it, all secrets are lost.
- **A new key:** add it, and make it the current one: `{ current: 'v2', keys: { v1, v2 } }`. The old one still opens what it sealed. Seal those again
  when you can. `box.keyOf(stored)` tells you the key, and so does the text in front of the dot.
- `open` throws a `SecretBoxError` with the code `SECRET_KEY_MISSING` or `SECRET_UNREADABLE`.
- Of a token that you gave out, store only the hash: `sha256(token)`. For the passwords of your users, there is `@openprim/auth`.

## Bytes as text, and hashes

```ts
import { fromBase64, fromHex, sha256, toBase64, toBase64Url, toHex } from '@openprim/util/crypto'

toHex(bytes)       // 00fbffbe
toBase64(bytes)    // APv/vg==
toBase64Url(bytes) // APv_vg, for an address or a cookie
await sha256(file) // of a text or of bytes, as hex
```

`fromBase64` reads both kinds. `fromBase64` and `fromHex` throw a `SyntaxError` for a text that is something else.

## Rooted same-origin navigation

`@openprim/util/relative-url` exports `normalizeRelativeUrl(value)` and structural
`isRelativeUrlError`. It normalizes a rooted path, query and fragment without adopting a
caller host. Absolute or scheme-relative URLs, unsafe decoded separators, malformed encoding,
controls and unpaired Unicode surrogates are rejected with `INVALID_RELATIVE_URL`, never
input text. Input is bounded to2048 code units. Route authorization and query meaning remain
the consuming application's responsibility. This leaf does not navigate or call a provider.

## Outbound HTTP on Workers and Node

`@openprim/util/outbound-fetch` exports `outboundFetch(input, init, { fetch, signal, timeoutMs })`,
`readBoundedBytes` / `readBoundedText(response, { maxBytes, signal, timeoutMs })`, `remainingMs`, `OutboundFetchError`, the structural
guard `isOutboundFetchError`, `isRedirectResponse` and `OUTBOUND_MAX_BYTES` (16 MiB). Cloudflare Workers'
fetch refuses `redirect: 'error'` with a TypeError before any request, so every request goes out with
`redirect: 'manual'` and a redirect answer (any 3xx, or an opaque redirect) becomes
`OutboundFetchError('redirect')` with its body cancelled: the Location is never requested, so credentials
never reach it. Transport failures are `network`, `deadline` or `canceled` with fixed messages (the
transport's own error is the non-enumerable `cause`), also while a body is read: a connection that breaks off is `network`, and an
abort of the signal that `outboundFetch` got is `canceled`. A body that is no UTF-8 is `invalid_text` in `readBoundedText`, and
isn't worth another try; an injected `fetch` keeps a package's test seam. The
request's `timeoutMs` ends when the response arrives; a body read has its own `timeoutMs` (pass `remainingMs` of the
call's budget). Deadlines take any positive finite number of milliseconds, rounded up, at most `OUTBOUND_MAX_TIMEOUT_MS`
(2^31 - 1 ms; a longer one is a `RangeError`, as Node would clamp it to an instant timeout), and they hold even
against a transport or body source that ignores cancellation. The
leaf is tested under Node and inside workerd (`vitest.cloudflare.config.ts`).

`outboundFetch` does not check where an address leads. Private and internal addresses are requested like any other. For an address that a
stranger typed in, give it `publicFetch`, which is next.

## Addresses that somebody typed in

A server that sends requests to an address of a stranger can be made to talk to its own network: a database, an admin page, the metadata
service of a cloud. Check the address when you save it, and connect with `publicFetch`:

```ts
import { outboundFetch, readBoundedText } from '@openprim/util/outbound-fetch'
import { publicUrl } from '@openprim/util/public-address'
import { publicFetch } from '@openprim/util/public-address/node'

const url = publicUrl('https://example.com/feed.xml') // a URL, or null
if (!url) throw new Error('Please enter an address that starts with https://')

const response = await outboundFetch(url, {}, { fetch: publicFetch, timeoutMs: 10_000 })
const text = await readBoundedText(response, { maxBytes: 1_000_000, timeoutMs: 10_000 })
```

- **`publicUrl(value)`** takes a full name with `https`. It gives `null` for an IP address, for names such as `localhost` and `db.internal`, and
  for an address with a password or a port. `{ protocols: ['http:', 'https:'] }` and `{ ports: 'any' }` allow more.
- **`publicFetch`** is a `fetch` for Node. A public name can lead to a private address, or change after you checked it, so it looks at the address
  while it connects. When that is private, it throws a `NotPublicError`, which `outboundFetch` has as the `cause` of its own error.
- It never follows a redirect: you get the answer with its `Location`. Check that with `publicUrl`, too, before you go there. It uses no proxy.
- **On Cloudflare Workers,** use `publicUrl`, the global `fetch` and the compatibility flag
  [`global_fetch_strictly_public`](https://developers.cloudflare.com/workers/configuration/compatibility-flags/). That `fetch` can't reach a
  private network, unless your Worker has a binding for it. The flag is required: without it, a request to a host in your own zone goes
  straight to your server, past the protection of Cloudflare.
- `isPublicIp(address)` and `isPublicHost(url.hostname)` answer the same question for an IP address and for a host.

## Shared lifetime of a response

`@openprim/util/http-cache-headers` writes cache headers with `cacheHeaders`, and `sharedMaxAge(headers)` reads them back: the
seconds a shared cache may keep the response, or `null` when it may not share it. A CDN header of any of the three profiles
decides, the shortest one if there are several; without one, `Cache-Control` needs `s-maxage`, or `public` with `max-age`.
`private`, `no-store` or `no-cache` in any of them, a zero, invalid or repeated lifetime, and a header that cannot be parsed
give `null`. So `cacheHeaders({ browser: { noCache: true }, cdn })` is not shareable here; use
`browser: { maxAge: 0, mustRevalidate: true }`, the default beside a `cdn` block. `Set-Cookie`, `Vary` and the status are left
to the caller.

## Polling from a browser tab

`@openprim/util/visible-poll` exports `createVisiblePoll(run, { intervalMs, immediate, onError })`, which returns
`{ refresh(), stop() }`. It runs nothing while the tab is hidden and never runs twice at the same time.

```ts
import { createVisiblePoll } from '@openprim/util/visible-poll'

const poll = createVisiblePoll(async (signal) => {
  const response = await fetch('/api/unread', { signal })
  if (!response.ok) throw new Error('unread count unavailable')
  showUnread(await response.json())
}, { intervalMs: 30_000, immediate: true, onError: reportError })

poll.refresh() // after the user did something that changes the answer
poll.stop() // when the view goes away
```

- `run` may be sync or async. The next wait starts when a run settles. A run that never settles ends the polling, so give
  it a deadline of its own, for example `AbortSignal.any([signal, AbortSignal.timeout(10_000)])`.
- A run that comes due while the tab is hidden happens once, as soon as the tab is shown. If none came due, the rest of the
  interval is waited out. A run in flight when the tab hides is left to finish.
- `immediate` (default false) makes the first run due at once instead of after one interval.
- `refresh()` runs now and restarts the interval. During a run it shares that run, whose answer may predate the call. This
  includes a call from `onError`, which is therefore not a retry. In a hidden tab with no run in flight, it runs once when
  the tab is shown.
- `stop()` is final: it aborts `signal`, and nothing runs or is reported afterwards.
- A run that throws or rejects goes to `onError`, and polling goes on at the same interval. Without `onError` the failure
  is ignored, and so is a failure of `onError` itself.
- `intervalMs` is a positive finite number of milliseconds, rounded up, at most 2^31 - 1, otherwise a `RangeError`:
  browsers and Node fire a longer timer at once.
- Without a `document` (server rendering, workers) the handle is inert: no timer and no run, not even for `refresh()`.

## Preparing the next page of a site

`@openprim/util/preload/document` makes tasks for the scheduler in `@openprim/util/preload`. A task gets the document behind
a link, and that page's main image, before the click. It is for sites made of server-rendered documents. When a task runs
(hover, focus, touch, warm-up, never with Save-Data) stays the decision of the scheduler and `@openprim/util/preload/browser`.

```ts
import { createPreloader } from '@openprim/util/preload'
import { bindPreloadIntent, installPreloadPolicy } from '@openprim/util/preload/browser'
import { createDocumentPreload } from '@openprim/util/preload/document'

const preloader = createPreloader({ ready: true })
installPreloadPolicy(preloader)

const pages = createDocumentPreload({
  // Used where the browser has no speculation rules.
  prefetch: async (href, signal) => {
    const response = await fetch(href, { signal, priority: 'low' })
    if (!response.ok) throw new Error('page unavailable')
    await response.text()
  },
})

const wide = matchMedia('(min-width: 1024px)')
for (const link of document.querySelectorAll<HTMLAnchorElement>('a[data-product]')) {
  const task = pages.task(link, (card) => (wide.matches ? card.dataset.heroWide : card.dataset.hero))
  bindPreloadIntent(link, preloader, task)
}
```

**Choose the links yourself.** A prefetch is a real GET request with the visitor's cookies. The module never looks for links,
because a page has links such as "sign out" or "add to cart". Register only links that are safe to follow unasked.

- A link is skipped, without an error and with its image, when it leads to another origin, is not http(s), leads to the
  current page (same path and query, so also `#part`), has `download`, or opens elsewhere through `target` or
  `<base target>`. Only an empty target and `_self` count as this tab.
- The address is read when the task runs. When the `href`, `target` or `download` of a prepared link changes later, its mark is
  removed right after the change, because the browser would otherwise prefetch the new address by itself. That is a safety net,
  not a guarantee: do not register a link element that may later lead to an unsafe address.
- `prefetch(href, signal)` gets an absolute address without a fragment. What it fetches helps only if the browser may reuse it
  for the click: a page sent with `Cache-Control: no-store` is fetched again.
- A page or image that is ready is not prepared again. A canceled or failed one is, the next time its link asks. Nothing retries
  by itself. If only the image failed, only the image is asked for again.
- `dispose()` is final. It removes the marks and, with the last instance on the page, the rule, and the browser then drops the
  prefetches it has not used. A `prefetch` or an image still in flight ends with the preloader's `clear()` or `dispose()`.
- Without a `document` (server rendering, workers) the tasks do nothing.

### The document: speculation rules or `prefetch`

Where `HTMLScriptElement.supports('speculationrules')` says yes, a task marks its link with `data-openprim-prefetch`
(`PREFETCH_ATTRIBUTE`). The first one also adds one `<script type="speculationrules">` to the page, which prefetches marked
links at once. It never prerenders, because that would run the next page's scripts. The task is then `ready`, which means that
the browser has been asked: it may decline, for example in battery saver mode, and it keeps a prefetched page for a limited
time (5 minutes in Chrome). The scheduler's `concurrency` therefore does not limit these prefetches, and its `clear()` does not
take one back. `dispose()` here does. The last 50 links of an instance stay marked, as Chrome holds at most 50 such prefetches.

Elsewhere the task calls `prefetch`. Without that option nothing is fetched for the document, only the image.

| Browser, checked on 2026-12-22 in MDN's compatibility data | Document |
| --- | --- |
| Chrome and Edge 121 or later, Safari 27.3 or later | The rule |
| Firefox 162 (the current release) | `prefetch` |
| Chrome and Edge 109 to 120 | Nothing: they have speculation rules, but not the kind that selects links |

The browser offers no way to ask for that kind of rule alone. Firefox's preview builds have rules without it too, so a later
Firefox can end up in the last row.

### Content-Security-Policy

An inline speculation rules script needs permission in `script-src` (or in `script-src-elem`, if the policy has one) like any
inline script. `SPECULATION_RULES` is its exact text. It never depends on the page, the links or the options, so one hash allows
it everywhere:

```ts
import { createHash } from 'node:crypto'
import { SPECULATION_RULES } from '@openprim/util/preload/document'

const hash = createHash('sha256').update(SPECULATION_RULES).digest('base64')
const policy = `script-src 'self' 'sha256-${hash}'`
```

- Compute the hash from the constant instead of pasting it, so that it follows an upgrade.
- With a policy built on nonces, pass `createDocumentPreload({ nonce })` instead.
- The keyword `'inline-speculation-rules'` is not needed. Documentation differs on how it combines with hashes and nonces, so
  allow the script by its hash or by a nonce.
- A policy that relies on `'unsafe-inline'` needs none of this. Adding a hash or a nonce makes browsers ignore `'unsafe-inline'`.
- When the policy blocks the script, the browser reports a violation and nothing is prefetched. `prefetch` is not called then,
  because the page cannot tell.
- Under Trusted Types, adding the script can be refused, and the task then uses `prefetch`. To keep the rule, put
  `<script type="speculationrules">` with exactly this text in your HTML: the module finds it and adds none.

### The main image

The second argument of `task` is an address, a `PreloadImage` (`{ src, srcset, sizes, crossOrigin }`), or a function of the link
that returns one of these or nothing. The function runs when the task runs, so it can choose by screen width.

Give the same `srcset`, `sizes` and `crossOrigin` as the next page's `<img>`. Without them the browser picks another file, or
requests it in another mode, and downloads it again after the click. Relative addresses count from the current page. For a
`<picture>`, name the file that this browser would pick.

`createImagePreloadTask(image)` is the same for an image inside the current page, such as the next one of a gallery:

```ts
import { warmPreloads } from '@openprim/util/preload/browser'
import { createImagePreloadTask } from '@openprim/util/preload/document'

warmPreloads(preloader, [createImagePreloadTask({ src: '/photos/2.jpg', srcset: '/photos/2-640.jpg 640w, /photos/2.jpg 1600w', sizes: '100vw' })])
```

## Forms and requests from your own pages only

With a cookie session, `@openprim/util/csrf` tells a request from your pages from one that another site sends in the visitor's
name:

```ts
import { issueSessionCsrfToken, verifySessionCsrfToken } from '@openprim/util/csrf'

const token = await issueSessionCsrfToken(session.id, secret) // for your page
const ok = await verifySessionCsrfToken(request.headers.get('x-csrf-token'), session.id, secret)
```

The token works for this session only. Before there is a session, as on a sign-in form, use `isSameOrigin(request.headers,
['https://app.example.com'])`. `verifyDoubleSubmit` compares a random token in a cookie with the one in a field. It needs `isSameOrigin`
next to it and a cookie whose name starts with `__Host-`, because another subdomain can set a cookie for your domain.

## Budget of costly actions per request

`@openprim/util/budget` caps how many costly actions (database connections, storage writes, mails, calls to
other services) one request or job may make. `createBudget({ scope, limits })` takes the limits from the host,
and each use is charged before its action, so a loop that grows with its input is refused at the limit
instead of running up cost:

```ts
import { createBudget, isBudgetExceededError, type Budget } from '@openprim/util/budget'

async function sendMail(budget: Budget<'mail'>, message: Message): Promise<void> {
  budget.charge('mail')
  await mailer.send(message)
}

export async function placeOrder(order: Order): Promise<Response> {
  const budget = createBudget({ scope: 'POST /orders', limits: { database: 1, mail: 3 } })
  try {
    for (const message of messagesFor(order)) await sendMail(budget, message)
    return new Response(null, { status: 204 })
  } catch (error) {
    if (!isBudgetExceededError(error)) throw error
    console.error('budget exceeded', error.scope, error.resource, budget.snapshot())
    return new Response(null, { status: 500 })
  }
}
```

- `charge(resource, amount = 1)` counts the use, or throws `BudgetExceededError` (`code` `BUDGET_EXCEEDED`, with
  `resource`, `limit`, `used`, `requested` and `scope`) and counts nothing when the whole amount does not fit.
  Charge a batch once with its size to refuse it before any of it starts.
- `run(resource, action, amount?)` charges, then calls the action and returns its result. A refusal is thrown at
  once, also for an async action, so `.catch()` on the result does not see it; `await` it inside `try`.
- `used(resource)` and `remaining(resource)` read one count. `snapshot()` is a frozen plain object of the counts of
  every resource, ready to log.
- A failed action stays charged: its cost was incurred. Charge inside a retry loop, once per attempt.
- A retried request gets a new budget and repeats the actions that were already done, so do not answer a refusal
  with a status that invites a retry.
- The resource names are the keys of `limits`, so a misspelt one does not compile. At run time an unknown
  resource, or an amount that is not a positive safe integer (0 included), throws a `RangeError`. A limit is a
  non-negative safe integer; 0 refuses every use.

Create one budget per request or job and pass it to the helpers that spend it. Never create it at module scope:
all requests would share one count that never resets, until every use is refused. The count is synchronous and in
memory, so concurrent work in the request cannot pass the limit, but other processes do not see it, and only
helpers that charge are capped.

This is not `@openprim/metering`, which records each customer's usage in a database and applies their
entitlements over time. A budget knows no customer, stores nothing and ends with its request. Use metering for
what a customer may consume, and a budget for what one request may cost.

## Message templates

`@openprim/util/template/text` exports `render(template, data)` for plain-text bodies and
subjects. `@openprim/util/template` exports the same renderer along with
`renderHtml(template, data)` and `escapeHtml(text)`. Both renderers read own properties of
`data` and substitute an empty string for missing values.

Use `renderHtml` with trusted HTML markup and `{{key}}` slots in ordinary HTML text, such
as `<p>Hello {{name}}</p>`. It escapes each value and preserves the template's markup.
Slots in tags, attributes, comments, special elements such as `<script>` and `<textarea>`,
template contents, SVG, or MathML
raise `HtmlTemplateContextError` before any substitution, even for a missing value. The
error exposes the code `UNSAFE_HTML_TEMPLATE_CONTEXT` and the slot's source offset.
Entity-encode literal `<` in template text.

`@openprim/mail` and `@openprim/notifications` re-export the renderers, error class, and
`isHtmlTemplateContextError`. `notify` applies the same rule to `template.html` and rejects
an invalid template before sending. For dynamic URLs or rich templates, render the HTML
with a context-aware renderer in the host and pass the rendered markup without slots.

## Import paths

Import the named capability you need; the package export map and declaration files describe
its independent typed leaves. Host/provider/framework adapters remain in their owning modules.
