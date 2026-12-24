# @openprim/visits

Counts the page views and visits of your site: which pages, where people came from, and which searches found nothing. It needs no cookies and no tracker, and keeps sums in your own Postgres or Cloudflare D1, with nothing about a person.

More on the package page: [openprim.net/packages/visits](https://openprim.net/packages/visits)

```sh
npm install @openprim/visits @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import { createVisitCounter, markPage, pushSchema, readVisits, visitsSchema } from '@openprim/visits'
import { visitHandler } from '@openprim/visits/http'
import { pglite } from '@openprim/db/pglite'

const db = pglite(visitsSchema)
await pushSchema(db) // creates the tables, once

const secret = 'a long random text that stays on your server'
const timeZone = 'Europe/Berlin' // decides when a day ends
const counter = createVisitCounter({ timeZone }) // one for the whole site, kept as long as the server runs
let saving: Promise<void> | undefined
const handle = visitHandler({ counter, secret, db: () => db, waitUntil: (work) => { saving = work } })

// Your server signs each page that it shows.
const mark = await markPage(secret, '/about')

// The browser sends the mark back once somebody looks at the page. `reportVisit` does this for you.
await handle(new Request('https://example.com/api/visit', {
  method: 'POST',
  body: JSON.stringify({ ...mark, arrived: true, from: 'news.example' }),
}))

await saving // views are added up in memory, and written after 2 seconds
const { timeline, pages, sources } = await readVisits(db, { days: 7, timeZone })
console.log(timeline.at(-1)) // { day: '2026-12-24', views: 1, visits: 1 }
console.log(pages, sources) // [{ name: '/about', amount: 1 }] [{ name: 'news.example', amount: 1 }]
```

A view is one page that somebody looked at. A visit is a view that began on another site, with a bookmark or with a typed address. Two visits of one person are two visits, because nobody knows that it was the same person.

## In your pages

Put the mark into the page, and let the browser report it. In Astro:

```astro
---
import { markPage } from '@openprim/visits'
const mark = await markPage(secret, Astro.url.pathname)
---
<span hidden data-visit={JSON.stringify(mark)}></span>
<script>
  import { reportVisit } from '@openprim/visits/browser'
  const mark = document.querySelector<HTMLElement>('[data-visit]')?.dataset.visit
  reportVisit({ mark: JSON.parse(mark ?? 'null'), url: '/api/visit' })
</script>
```

- **The mark is the same for everybody,** so a cached page can carry it.
- **Mark only pages that exist.** Otherwise people can fill your numbers with addresses that never were. Don't mark a page with a secret or a person in its address, such as `/reset/<token>`.
- **Escape the mark.** It holds text from the address and the search. Astro, React and other templates do that for you.
- `/café`, `/caf%C3%A9/` and `/café?page=2` are one page. `markPage` gives `null` for a path of more than 300 characters, and `reportVisit` then sends nothing.
- For a search that found nothing, give its words: `markPage(secret, '/search', { missedSearch: 'red shoes' })`. They are left out when they have an @, more than 6 digits or more than 80 characters, because they may be about a person.
- `reportVisit` waits until somebody really sees the page, and stores nothing. It sends nothing for Do Not Track, Global Privacy Control or an automated browser. In an app that changes pages without loading them, call it for each page.

## On your server

In a Worker, with D1:

```ts
import { createVisitCounter, visitsSchema } from '@openprim/visits'
import { visitHandler } from '@openprim/visits/http'
import { d1 } from '@openprim/db/d1'

const counter = createVisitCounter({ timeZone: 'Europe/Berlin' }) // outside of the requests

// In the route for POST /api/visit:
const handle = visitHandler({
  counter,
  secret: env.VISITS_SECRET,
  db: () => d1(env.DB, visitsSchema),
  waitUntil: (work) => ctx.waitUntil(work), // on a server of your own: () => {}
})
return handle(request)
```

It answers 204. A mark that your site did not make is a 400, and a body of more than 4 KB is a 413, both without a query.

- **A mark doesn't prove that somebody was there.** Somebody can send a real one many times, with any source. So limit how often one visitor may ask, for example with `limitVisitors` from `@openprim/util/rate-limit`.
- **A real mark can be sent from another site, too.** Somebody can copy one from your page into a page of their own, and then every visitor there counts as one of yours. If you mind, check the `Origin` before the handler. Browsers always send it with a `POST`, but a program can write anything there, so you still need the limit.

  ```ts
  import { isSameOrigin } from '@openprim/util/csrf'

  if (!isSameOrigin(request.headers, ['https://example.com'])) return new Response(null, { status: 403 })
  return handle(request)
  ```
- **Robots and your own team** count like everybody else. To leave them out, answer their requests before they reach the handler.
- **Make one counter for each site,** because it doesn't know sites apart.
- **What is in memory is lost** when the process ends. When a sum can't be written, it is lost too, and `report` gets the error: `createVisitCounter({ timeZone, report })`. That is `console.error` unless you say otherwise.

## What it costs on D1

D1 bills written rows, so a sum is collected for 20 seconds there, and for 2 on Postgres. `collectMs` changes that. On Workers, stay at 20 seconds or less: they end the work 30 seconds after the answer, so a sum that takes longer would never be written. A sum has one row for the day and one for each page, source and search in it, up to 200.

A day writes its first 10,000 rows of details in full. Of each further 10,000 it writes one in 2, 4 and 8, and after that one in 16, and counts each that many times. The views and visits of a day are always exact. When the lists are estimates, `readVisits` says so with `estimated`. Postgres writes everything.

## Reading and deleting

`readVisits(db, { days, timeZone })` takes 1 to 400 days. Besides the `timeline` it gives the top 10 `pages`, `sources` and `searches`, or as many as you ask for with `top`, up to 100. `before` has the sums of the same number of days before, or `null` when not all of them were counted. `since` is the first day that was counted. A source with an empty name means a typed address, or a browser that doesn't say.

```ts
await forgetVisits(db, '2025-12-24') // deletes the details of the days before, and keeps their totals
```

Call that now and then, for example once a day. Both functions ask nobody for a right, so decide first who may see your numbers.

The first example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`: a Postgres one, or `d1` for Cloudflare D1. With Drizzle Kit, export `visitsDays` and `visitsCounts` from your schema file instead of calling `pushSchema`. For D1 migration files, `visitsD1Sql()` gives the statements.
