# Page views without cookies

`@openprim/visits` counts page views and visits of a site: which pages, from where, and which searches found nothing. It stores sums and nothing about a person. It works on Postgres and Cloudflare D1.

## Why

Most sites want four numbers and get a tracker, a consent banner and a script of somebody else for them. Counting sums needs none of that. What makes it hard is the cost of one write per view on a small plan, and visitors who can report anything they like.

## What is stored

| `visits_days` | |
| --- | --- |
| `day` | `text`, `2026-12-24` in the time zone of the site. Primary key |
| `views`, `visits` | `integer` |
| `details` | `integer`: how many rows of details the day asked for |

| `visits_counts` | |
| --- | --- |
| `kind` | `page`, `source` or `search` |
| `day`, `name` | `text` |
| `amount` | `integer` |

Primary key: kind, day and name. `pushSchema` makes both tables, and `visitsD1Sql` gives the statements for D1. No address, cookie, browser name or id of a visitor is stored, logged or put into a hash.

A view is one page that somebody looked at. A visit is a view that began on another site, a bookmark or a typed address. Two visits of one person are two visits.

## The page

1. The server signs the path: `markPage(secret, path, { missedSearch? })` gives `{ page, missed?, key }` or `null` for a path that can't be read or has over 300 characters. The mark is the same for everybody, so a cached page can carry it.
2. In the browser, `reportVisit({ mark, url })` of `@openprim/visits/browser` waits until the page is really seen, and sends the mark, whether the visit began here, and the host or `utm_source` it came from. Only the first report after a page was loaded can begin a visit, because an app can change pages without loading them. It stores nothing. It sends nothing for Do Not Track, Global Privacy Control, an automated browser or a mark that is `null`.
3. `visitHandler({ counter, secret, db, waitUntil })` of `@openprim/visits/http` gives a function that takes the `POST`, checks the signature and answers 204. A bad mark is 400, a body over 4 KB is 413, and another method is 405. It takes and returns web-standard `Request` and `Response`. `db` is a function, and is only called for a view that counts.

A path is stored decoded and in one form, so that one page is one row: it begins with one slash, and has no query, no fragment and no slash at its end. `%`, `/`, `?`, `#`, `\` and control characters inside a part stay encoded, because without that it would be another path.

The signature keeps made-up pages and searches out. It doesn't prove that a person was there: somebody can send a real mark many times. The app limits requests in front of the handler, for example with `@openprim/util/rate-limit`.

The words of a search are dropped when they have an @, more than 6 digits or more than 80 characters, because they may be about a person. A source is a host without `www.` and port, or the name of a campaign with up to 100 letters, digits, spaces, dots, hyphens and underscores. Anything else is stored as an empty source.

## Counting

`createVisitCounter({ timeZone, collectMs?, report? })` lives as long as the process, one for each site. `counter.count(report, { db, waitUntil })` adds a view to a sum in memory, and the first view of a sum writes it a moment later, through `waitUntil`: after 2 seconds on Postgres and 20 on D1. A sum belongs to one day, so a view after midnight begins a new one. A sum whose writer is gone is taken over by the next view. A process that ends loses the sum in its memory. A sum that can't be written is lost too, because a second try could count it twice. `report` gets the error, `console.error` unless the app says otherwise, and the promise for `waitUntil` never fails.

A sum holds at most 200 names, and further names only count in the totals.

D1 bills written rows. So on D1 a day writes its first 10,000 rows of details in full, then one of 2, 4 and 8 for each further 10,000, and one of 16 after that, each counted that many times. The totals of a day are always exact. Postgres writes everything.

## Reading

`readVisits(db, { days, timeZone, top?, now? })` gives:

| Field | |
| --- | --- |
| `timeline` | Every day of the period with `views` and `visits`, the last one today, days without any included |
| `before` | The sums of the same number of days before, or null when not all of them were counted |
| `since` | The first day that was counted, or null |
| `pages`, `sources`, `searches` | The `top` 10 as `{ name, amount }`. An empty source means a typed address or a browser that doesn't say |
| `estimated` | Whether a day was so busy that the three lists are estimates |

`days` is from 1 to 400 and `top` from 1 to 100. `forgetVisits(db, before)` deletes details before a day such as `2025-12-24`, and the totals stay. The app calls it, for example once a day. A wrong value throws `VisitsValidationError` with the `field`, before any query.

Reads and `forgetVisits` take no actor: the app decides who sees its numbers.

## Not included

- Unique visitors, sessions and paths through a site. They need an id for a visitor.
- Titles of pages. The app knows them by path.
- Charts.
