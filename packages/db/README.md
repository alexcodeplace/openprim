# Database query and transaction contracts

A Drizzle client for Postgres, Neon and Cloudflare D1. On Neon, `db.transaction` works next to queries over HTTP, and on D1, `writeOnce` and `together` save several changes as one.

More on the package page: [openprim.net/packages/db](https://openprim.net/packages/db)

```sh
npm install @openprim/db drizzle-orm pg
```

`pg` is the driver for the first example. For another database, take its driver instead: `@neondatabase/serverless`, `postgres` or
`@electric-sql/pglite`. Cloudflare D1 needs none.

## Postgres with pg

```ts
import { nodePg } from '@openprim/db/node-pg'

const db = nodePg(databaseUrl, schema)
await db.transaction(async tx => {
  // The adapter that opened the transaction supplies and invalidates this callback handle.
  await tx.insert(schema.example).values({ id: 'example' })
})
await db.close()
```

`schema` holds your Drizzle tables. The address opens a pool, so make `db` once per process on Node, and once per request on
Workers. When a connection breaks while nobody uses it, `onError` hears of it, or `console.error` without one.

Pass your own pool instead of the address to set how many connections it opens. Then you listen for its errors and end it
yourself, because `db.close()` leaves it open.

Do not cast arbitrary database/client objects into `PostgresTransaction`. The capability
exists only inside the original adapter callback, is different in nested savepoints and is
invalid after callback completion. Catching a failed nested operation cannot make the outer
transaction commit a partially successful financial operation. Current transaction identity
and operation-tracking algorithms are shared unchanged by all native driver adapters.

Invalid constructor pool/schema shapes throw `NodePgConfigurationError`; its structural
`isNodePgConfigurationError` guard distinguishes known configuration failures without exposing
connection secrets. Network/query errors remain the driver's actual failures.

Every database has a path of its own, so you only load the driver that you use.

## Neon

```ts
import { neon } from '@openprim/db/neon'

const db = neon(env.DATABASE_URL, schema)

await db.select().from(posts)                                  // over HTTP
await db.transaction((tx) => tx.insert(posts).values(post))     // over a connection
```

Queries go over HTTP, which is the fastest way for a single one. A transaction opens a connection and closes it at the end, because a Worker can't
keep one between two requests. So a transaction takes a few round trips longer to start. Several statements that need nothing from each other also
fit into `db.batch([…])`: they succeed or fail together, in one request over HTTP.

- `neon(url, schema, { fetchOptions: { signal } })` ends the queries over HTTP. It has no effect on a transaction.
- Node needs version 22 for the connection.
- To keep connections open, or for time limits in a transaction, there is `neonServerless` in `@openprim/db/neon-serverless`.

## SQL that you write yourself

`execute` gives a plain list of rows, with every client of this package and with D1, also in a transaction:

```ts
import { sql } from 'drizzle-orm'

const [post] = await db.execute<{ id: string; title: string }>(sql`SELECT id, title FROM posts WHERE id = ${id}`)

const closed = await db.execute<{ id: string }>(sql`UPDATE posts SET closed = true WHERE author = ${userId} RETURNING id`)
closed.length // how many
```

Drivers count the changed rows in different ways, and some not at all. `RETURNING` gives them with every driver.

A function of yours that only needs `execute` can take the type `Executes` from `@openprim/db`. Every client and transaction
of this package fits it, and so does what `fromDrizzle` gives.

## Your own Drizzle client

If your app already has a Drizzle client, keep it. `fromDrizzle` gives the packages what they need, for the client and for a
transaction that is already open:

```ts
import { fromDrizzle } from '@openprim/db'

const teams = createTenancy({ store: dbTenants(fromDrizzle(db)), roles })

await db.transaction(async (tx) => {
  await tx.update(baskets).set({ state: 'closed' }).where(eq(baskets.id, basketId)) // your own code
  await failOrder(fromDrizzle(tx), orderId, 'canceled')                             // ours, in the same transaction
})
```

- Your own `db` and `tx` stay as they are: their `execute` still gives you what your driver gives. The packages need the handle of `fromDrizzle`,
  whose `execute` gives [plain rows](#sql-that-you-write-yourself).
- No cast is needed, and calling it again for the same client or transaction gives the same handle.
- In a transaction that you opened, two checks are missing: that it is still open, and that no error of ours was caught inside it. So
  let our errors through. `fromDrizzle(db).transaction(…)` has both checks.
- It is for Postgres. For D1, use `d1`.

## Lists with a next page

A cursor is a text that says where the next page starts. It has the time and the ID of the last row, so no row comes twice or gets lost,
also when many were made at the same moment:

```ts
import { cursorAfter, exactTime, olderThan, readCursor } from '@openprim/db'
import { desc } from 'drizzle-orm'

const after = cursor ? readCursor(cursor) : undefined
if (after === null) return new Response('Unknown page', { status: 400 }) // not one of yours

const rows = await db.select({ post: posts, time: exactTime(posts.createdAt) }).from(posts)
  .where(after && olderThan(posts.createdAt, posts.id, after))
  .orderBy(desc(posts.createdAt), desc(posts.id)).limit(21)
const last = rows.length > 20 ? rows[19] : undefined
const nextCursor = last ? cursorAfter({ createdAt: last.time, id: last.post.id }) : null
```

- It is for Postgres, for IDs that are a `uuid`, and for a list with the newest first.
- **`exactTime` is there because Postgres counts microseconds** and a `Date` only milliseconds. A column with `precision: 3` doesn't need it.
- With an index on `(created_at, id)`, a late page is as fast as the first one.

## One at a time

`lock` lets one transaction after the other do the same work. Whoever asks for the same name waits until yours has ended:

```ts
import { lock } from '@openprim/db/locking'

await db.transaction(async (tx) => {
  await lock(tx, `invoice-number:${shopId}`)
  const number = await highestInvoiceNumber(tx, shopId) + 1
  await saveInvoice(tx, { shopId, number })
})
```

- Put everything into the name that makes it the same work. With only `invoice-number`, all shops would wait for each other.
- It is the same lock as `pg_advisory_xact_lock(hashtextextended(name, 0))` in SQL, so you can change your code one place at a time.
- If a row exists that stands for the work, `SELECT … FOR UPDATE` on that row does the same. `lock` is for when there is none yet.
- Take two locks in the same order everywhere, or two transactions wait for each other, and Postgres ends one of them.
- It needs a transaction of Postgres. D1 has none, and runs a `batch` as one step anyway.

## Read, decide and write as one step

`writeOnce` is for a change that depends on what is there now, on Postgres and on D1. Your plan reads, and says what to write:

```ts
import { writeOnce } from '@openprim/db/one-write'
import { sql } from 'drizzle-orm'

const left = await writeOnce(db, { lock: `stock:${id}` }, async (reader) => {
  const [item] = await reader.execute<{ pieces: number }>(sql`SELECT pieces FROM stock WHERE id = ${id}`)
  if (!item?.pieces) throw new Error('sold out')
  return {
    checks: [sql`(SELECT pieces FROM stock WHERE id = ${id}) = ${item.pieces}`],
    writes: [sql`UPDATE stock SET pieces = ${item.pieces - 1} WHERE id = ${id}`],
    result: item.pieces - 1,
  }
})
```

- On Postgres it is a transaction, or a part of yours, and calls with the same `lock` take turns.
- D1 has no locks. There the `checks` run in one batch with the writes. When one no longer holds, nothing is written and the plan is made
  again, up to ten times. So a plan only reads.
- Give both, and the change is safe on both databases.

[Transactions with Drizzle on Neon and Cloudflare D1](https://openprim.net/guides/drizzle-transactions-neon-cloudflare-d1) books the last seat of a workshop on both.

## Several changes as one

`together` saves everything that is called in it, or nothing, on Postgres and on D1. Give each call the `db` that you get:

```ts
import { together } from '@openprim/db/one-write'

await together(db, async (db) => {
  await remove(db, actor, entryId)                                      // @openprim/content
  await removeValues(db, actor, { type: 'content', id: entryId })       // @openprim/fields
  await removeTarget(db, actor, { type: 'content', id: entryId })       // @openprim/comments
})
```

- On Postgres it is a transaction, or a part of yours.
- On D1 all of them write in one batch at the end, each with its own checks. When something changed meanwhile, everything in it runs again,
  so do nothing else there, such as sending an email.
- On D1 a call sees what was there before, and not what the calls before it are about to write. So two calls that change the same thing do not fit
  together there. Then nothing is saved, and the error says which write it was, such as `write 2 of 3 in together`.
- Only what goes through `writeOnce` waits for the batch. A query that you run yourself on D1 runs at once.

## Several readings as one

`readTogether` reads several things as they were at one moment, for example for a file with everything:

```ts
import { readTogether } from '@openprim/db/one-write'

const file = await readTogether(db, async (db) => ({ orders: await listOrders(db), customers: await listCustomers(db) }))
```

On Postgres it is a transaction. D1 has none for reading, so there it reads until two readings are the same. When others change something every
time, it gives up after six with a `ChangedWhileReadingError` (`CHANGED_MEANWHILE`, 409).

## A health page

`dbHealth(db)` from `@openprim/db/health` asks your Postgres or D1 for `SELECT 1`. Give it to `handleHealth`:

```ts
import { dbHealth } from '@openprim/db/health'
import { handleHealth } from '@openprim/util/health'

app.get('/health', () => handleHealth([dbHealth(db)])) // 200, or 503 when the database does not answer
```

A monitor that calls it every minute also keeps a database awake that would otherwise sleep, as at Neon.

## Limit how often somebody can try

```ts
import { dbRateLimit, pushSchema } from '@openprim/db/rate-limit'

await pushSchema(db) // creates the table, once
const limit = dbRateLimit(db, { name: 'contact', limit: 5, seconds: 60 })

const { success } = await limit.limit({ key: user.userId })
if (!success) return new Response('Please wait a moment.', { status: 429 })
```

To count visitors who are not signed in, give it to `limitVisitors` of `@openprim/util/rate-limit`, because one visitor can have many addresses.

It has the shape of Cloudflare's rate limiter, so both fit wherever one of our packages asks for a `rateLimit`. This one counts in your
Postgres or D1, together for all servers, for as long as you say. The time starts with the first attempt, and attempts that are refused do not
make it longer. The table keeps a hash of each key and cleans itself. When the database does not answer, `limit` throws, so nobody gets past it.

[Rate limiting without Redis, for Next.js and Hono](https://openprim.net/guides/rate-limiting-without-redis-nextjs-hono) has one limit for logins and one for the whole API.

## Set-based reads and writes

`@openprim/db/set-based` handles a whole set of keys or rows in one statement instead of one round trip per item.

```ts
import { and, eq } from 'drizzle-orm'
import { anyOf, tuplesIn, insertMany, upsertMany } from '@openprim/db/set-based'

await db.select().from(orders).where(and(eq(orders.shopId, shopId), anyOf(orders.id, ids, 'uuid')))
await db.select().from(stock).where(tuplesIn([stock.warehouse, stock.sku], [warehouses, skus]))

await db.transaction(async (tx) => {
  await insertMany(tx, orders, newOrders)
  await upsertMany(tx, stock, levels, { target: [stock.warehouse, stock.sku], set: ['quantity'] })
})
```

> **Open the transaction yourself.** A large set is written in several statements. They are atomic only inside a
> transaction the caller opened. On a plain database handle each one commits by itself, so a failure leaves the earlier
> ones in place.

- `anyOf(column, values, type?)` is `column = any($1::type[])`, with all the values in one bound parameter.
  `tuplesIn(columns, valueLists, types?)` compares composite keys: tuple *i* is made of value *i* of each list. **An empty
  set matches nothing.** The type defaults to `text` and must be one of `text`, `uuid`, `smallint`, `integer`, `bigint`,
  `numeric`, `boolean`, `date`, `timestamp` and `timestamptz`. A `Date` is sent in UTC, as Drizzle's own date columns do.
  Null, undefined, NaN, infinite numbers, integers outside the safe range and invalid dates are rejected.
- `insertMany(tx, table, rows, { maxParams? })` and `upsertMany(tx, table, rows, { target, set, targetWhere?, setWhere?, maxParams? })`
  return the number of rows written, and send nothing for an empty list. `set` lists the columns an existing row takes from
  the incoming one, or is a Drizzle update set such as ``{ quantity: sql`${stock.quantity} + excluded.quantity` }``. A row
  that leaves out a listed column sets it to the column's default.
- A statement carries at most `maxParams` bind parameters, counted after Drizzle compiled it. The default is 32767, which
  every supported driver can send. The protocol allows 65535, but postgres-js refuses 65534 or more, and PGlite drops a
  statement over 32767 without an error.
- Two rows with the same conflict target are refused before anything is sent. `targetWhere` is not evaluated, so this
  includes rows that a partial unique index would leave out: write those in a separate call. Values that only the database finds equal,
  such as `1` and `1.0` in a numeric column, are refused by Postgres within one statement, but not across two.
- Refusals are `SetBasedError`, with a `reason` of `invalid-input`, `duplicate-target` or `row-too-large`: nothing was
  sent. The fourth reason, `unknown-row-count`, comes after a statement was sent, so outside a transaction rows may have
  been written. Recognize them with `isSetBasedError`. Database errors pass through unchanged.

This subpath is for Postgres only. **SQLite and D1 are not supported**: D1 allows 100 bound parameters per query, so
multi-row writes would need a different design, and SQLite has no array parameters.

## Catching N+1 queries in tests

`@openprim/db/testing` checks that an operation sends the same number of queries whatever the number
of rows. Every client factory of this package accepts Drizzle's `logger`, and the counter is one:

```ts
import { pglite } from '@openprim/db/pglite'
import { createQueryCounter, expectQueriesIndependentOf, expectQueryBudget } from '@openprim/db/testing'

const counter = createQueryCounter()
const db = pglite(schema, { logger: counter })

await expectQueriesIndependentOf(counter, {
  seed: size => seedAuthors(db, size), // leaves exactly `size` rows; not counted
  run: () => listAuthorsWithBooks(db),
})
await expectQueryBudget(counter, 3, () => listAuthorsWithBooks(db))
```

- `expectQueriesIndependentOf(counter, { sizes?, seed, run })` seeds and runs at 1 and then 10 rows
  (or your two `sizes`). Different counts reject with both counts and the statement that repeated. It
  resolves to both measurements. Check their `result` too: a seed the operation cannot see also
  gives equal counts.
- `expectQueryBudget(counter, max, work)` rejects above `max` queries.
- `countQueries(counter, work)` only measures: `{ result, queries, statements }`.

Both expectations reject when the operation sent no queries, because a counter that is not attached
would otherwise always pass. Failures are plain `QueryCountError`s (`isQueryCountError`, with a
`reason`), so any test runner works. An error thrown by your own code comes through unchanged. One
counter measures one thing at a time: a parallel or nested measurement rejects with `overlap`.

**What is counted.** Each statement Drizzle hands to the driver counts once, also when it then fails.
The host may build Drizzle itself with `drizzle(client, { logger: counter })`.

| Client | `BEGIN`, `COMMIT`, `ROLLBACK` | Savepoints of nested transactions |
| --- | --- | --- |
| `node-pg`, `neon`, `neon-serverless` | counted | counted |
| `pglite` | not counted | counted |
| `postgres-js` | not counted | not counted |

A budget can therefore differ between drivers. A `batch` of the D1 and `neon` clients counts as
one query, however many statements it holds, and is listed as one text with the statements joined by
`;` and a newline. Drizzle's own `batch` on a handle you built yourself is not counted. Nothing sent
around Drizzle is counted, such as `db.$client` or a D1 binding used directly. Everything else that
uses the same client during a measurement is counted, so await all the work inside it.

**Privacy.** Reports hold SQL text and counts, never bound parameter values. Values written into the
SQL text itself, for example with `sql.raw`, are part of that text. A failed query rejects with
Drizzle's own error, which does list its parameters. Any other `logger` you pass to a client also
receives the parameter values.

## Owned Neon operation deadlines (candidate)

The serverless adapter accepts an optional operation with an AbortSignal and a remainingMs() callback from the caller's original monotonic deadline. This opts into the existing terminating lifecycle, including when poolConfig is omitted. New native allocations clamp supported configuration timeouts to remaining time; dispatch and late-success admission are sealed after abort/expiration. The guard invokes existing owned termination, never substitutes a timeout race for settlement. Always await close()/terminate() and preserve uncertain commit/cleanup outcomes. A deadline callback cannot extend the initial deadline. NeonOperationError and isNeonOperationError expose safe typed reasons without connection secrets.

Source-level regressions accompany this candidate. Native qualification, registry publication and consumer adoption remain required; this document does not claim a hard wall-clock return or server rollback after transport closure.
