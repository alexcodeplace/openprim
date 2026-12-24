# @openprim/jobs

Background jobs in the database that you already have, Postgres or Cloudflare D1. A job is saved together with your own data, runs again when it fails, and can wait for a time that you set.

More on the package page: [openprim.net/packages/jobs](https://openprim.net/packages/jobs)

Work that happens later: send the receipt, make the thumbnail, remind somebody tomorrow.

```sh
npm install @openprim/jobs @openprim/db drizzle-orm zod
```

```ts
import { createJobs, pushSchema } from '@openprim/jobs'
import { z } from 'zod'

await pushSchema(db) // creates the table, once

export const jobs = createJobs({
  db,
  handlers: {
    'order.receipt': {
      schema: z.object({ orderId: z.string() }),
      run: ({ orderId }, job) => sendReceipt(orderId, { idempotencyKey: job.id }),
    },
  },
  onError: (error, job) => report(error, job), // { id, type, attempt, final }
})

await db.transaction(async (tx) => {
  await placeOrder(tx, order)
  await jobs.add(tx, 'order.receipt', { orderId: order.id }) // saved with the order, or not at all
})
await jobs.run() // everything that is due
```

`db` is your Postgres, with or without transactions, or a D1 client of `@openprim/db`.

**Something has to call `jobs.run()`:** right after you added a job, and once a minute from a timer for those that wait. On Workers:

```ts
export default {
  async fetch(request, env, context) {
    // … add a job, then
    context.waitUntil(jobs.run()) // without waitUntil, it can be cut off when the request ends
  },
  scheduled: () => jobs.run(), // a cron trigger, * * * * *
}
```

Several servers can run jobs at the same time. Each job goes to one of them.

[Use Postgres as a job queue in Node.js, with Drizzle](https://openprim.net/guides/postgres-job-queue-nodejs-drizzle) sends a receipt for an order, and asks for a review a week later.

## What happens to a job

| | |
| --- | --- |
| `run` comes to its end | The job is done. The row stays in the table `jobs` as `completed` |
| `run` throws | It is tried again after 2, 4, 8 and 16 minutes. After the 5th try, it stays in the table as `failed`. Another number: `tries` beside `run`. The wait doubles each time and is never longer than a day |
| `run` throws a `TerminalJobError` | It has failed at once, because another try can't help |
| `run` returns `{ again: date }` | It runs again at that time, as often as you like. This is no failure |
| The data does not fit the schema | It has failed at once, with the code `JOB_PAYLOAD_INVALID`. `jobs.add` checks the data too, as JSON, so this only happens after you changed the schema. For a time, take a text and not a `Date` |
| Nobody knows the type | It is tried like every other job, because the server with the new code may still be starting. The code is `JOB_TYPE_UNKNOWN` |
| The server stops in the middle | It starts again after 15 minutes. If a job of yours takes longer than that, say so with `maxSeconds` |

**So a job can run twice.** Give `job.id` to your email or payment provider as the key of the request: it stays the same on every try.

`onError` gets every failed try. Without it, the type, the ID and the code of the error go to the log, and never the message or the data, because
those can be personal.

## Later, taken back, and failed

```ts
const id = await jobs.add(tx, 'upload.delete', { key }, { at: new Date(Date.now() + 3_600_000) }) // in an hour
await jobs.cancel(tx, id)  // false when it has started, or was tried before

await jobs.failed()        // { items: [{ id, type, data, attempts, error, createdAt, failedAt }], nextCursor }
await jobs.retry(id)       // 5 more tries, from now on

await jobs.nextDue()       // when the next job is due, or null
```

With an ID of your own, a UUID, a job is added only once: `jobs.add(tx, type, data, { id })`.

**On D1** there are no transactions. Save a job with your own data in one batch:

```ts
const receipt = await jobs.statement('order.receipt', { orderId })
await db.batch([db.prepare(insertOrder), db.prepare(receipt.sql)])
```

## Without a timer: the alarm of a Durable Object

`JobRunnerDO` runs what is due and wakes exactly when the next job is due. While no job waits, it costs nothing.

```ts
import { DurableObject } from 'cloudflare:workers'
import { JobRunnerDO } from '@openprim/jobs/do-runner'

export class JobsAlarm extends DurableObject<Env> {
  #runner = new JobRunnerDO(this.ctx.storage, createJobs({ db: connect(this.env), handlers }))
  alarm() { return this.#runner.alarm() }
  nudge() { return this.#runner.nudge() } // call it after jobs.add
}
```

When the database can't be asked for the next job, it asks again a minute later.

## Cloudflare Queues

`consume` runs the same handlers for messages `{ type, payload }`. Write handlers for more than one place with `defineJobs`, so that they know the
types of their data:

```ts
import { consume, defineJobs } from '@openprim/jobs/cf-queues' // works without a database, and without drizzle-orm

const handlers = defineJobs({ 'order.receipt': { schema, run } })

export default { queue: (batch) => consume(handlers, batch, { onError }) }

await env.QUEUE.send({ type: 'order.receipt', payload: { orderId } })
```

A message whose job failed goes back to the queue, also when nobody knows its type or its data does not fit. **Give the queue a dead-letter
queue:** at the limit of attempts, the job lands there. Without one, it is deleted.

`{ again: date }` brings the message back at that time, but after 12 hours at the latest, and it uses up one of the attempts of the queue.

A queue can deliver a message twice. `idempotency` skips a job that has run already:

```ts
await consume(handlers, batch, { idempotency: { key: (job, id) => id, store } })
```

`key` gets the job with the data as the schema returns it, and the ID of the message. It has to be different for each job. `store` keeps the keys:
`seen(key)` and `mark(key)`. Keep one for as long as its message can come back, which is up to 14 days with Cloudflare Queues, and longer if you
send messages back from the dead-letter queue. Two deliveries at the same moment can both run, so handlers still have to bear a second run.

A message can't be saved together with your order. If a job must never get lost, take `jobs.add`.

## A queue of your own in a Durable Object

Give `JobRunnerDO` handlers instead, and write two methods. It then runs one job for each alarm:

```ts
class DigestRunner extends JobRunnerDO {
  constructor(storage: DurableObjectStorage) { super(storage, handlers) }
  protected override async pullNext() { return takeFromStorage() } // { id, type, payload }, or null when none is ready
  protected override async hasBacklog() { return anythingLeft() }  // also what is due later
}
```

A handler that throws makes the alarm throw, after the next alarm was set. Your own queue decides whether the job comes again.

While `hasBacklog()` is true, the runner wakes every 1.5 seconds. If you can say when the next job is due, override `nextDueAt()`, and it wakes exactly
then. If you can't, `maxIdleDelayMs()` lets it wake less often:

```ts
  // These jobs are scheduled to the minute, so starting up to a minute late is fine.
  protected override maxIdleDelayMs() { return 60_000 }
```

With it, the delay doubles from 1.5 s up to that limit for each tick in a row that found nothing. A tick
that finds work, or that throws, goes back to 1.5 s. The limit is also how late a job can start, and so can
work added without a `nudge()`:

| `maxIdleDelayMs()` | A job scheduled for later starts at most | Wakes a day while nothing is ready, about |
| --- | --- | --- |
| not set | 1.5 s late | 57,600 |
| 10,000 | 10 s late | 8,640 |
| 60,000 | 60 s late | 1,440 |

Choose it for the most punctual job of the runner. It is asked on every tick, so it may depend on what is
queued, and a value under 1.5 s makes every tick that short. A value that is not positive and finite is a
`RangeError`. The count of idle ticks is kept in memory, so an eviction starts it again.

When the limit is above 1.5 s, call `nudge()` after queuing work that is ready now. It brings a backed-off
alarm forward to now, or to 1.5 s after the last tick when that is later, so calling it on every request
wakes the runner no more often than a flat 1.5 s re-arm. After an eviction it brings the alarm forward too.
The stored alarm does not say who set it, so every alarm more than 1.5 s and at most the limit away counts
as backed off, one set by `nudge(at)` included. Unless the runner re-armed that alarm itself, it remembers
the displaced time and arms it again after the early tick, also when `hasBacklog()` is false. This costs at
most one extra wake. The time is held in memory: after an eviction while an earlier alarm is pending,
the next alarm depends on `hasBacklog()`. An alarm further away was set by `nudge(at)` and stays;
`nudge(Date.now())` advances any alarm.

A runner with its own `runNext()` backs off only if that calls `super.runNext()`, because nothing else tells
that a tick found nothing.

## Waking only when there is work

`@openprim/jobs/wake` decides when a runner or an alarm wakes next. It holds pure functions with no
timers, storage or imports, so any alarm can use it. Times are epoch milliseconds or a `Date`.

`nextWakeAt({ now, periodMs, sources, maxIdleMs })` takes one report per source of work and returns
epoch milliseconds, or null when no wake is needed:

| Report | Meaning | Wake |
| --- | --- | --- |
| `{ state: 'active' }` | Has work due now, or did work in this pass | After `periodMs` |
| `undefined` | The source cannot say, for example because its read failed | After `periodMs` |
| `{ state: 'scheduled', dueAt }` | The first pending item is due at `dueAt` | The earliest `dueAt`, never before `now` |
| `{ state: 'empty' }` | Holds nothing | None |

The earliest of these times wins, so a busy or unreadable source never delays an item that another source
has due sooner. An empty `sources` list is not proof of idleness, so it also wakes after `periodMs`. When
every source is empty the result is null. Pass `maxIdleMs` for a safety wake in that case only.

Return the result from `JobRunnerDO.nextDueAt()`. An idle runner then sets no alarm, and a job due in an
hour causes one wake.

```ts
import { JobRunnerDO } from '@openprim/jobs/do-runner'
import { nextWakeAt, type WakeReport } from '@openprim/jobs/wake'

class OrderAlarm extends JobRunnerDO {
  constructor(storage: DurableObjectStorage) { super(storage, jobs) }

  protected override async runNext() {
    await super.runNext() // the jobs
    await sendDueReminders()
  }

  protected override async nextDueAt() {
    const sources = await Promise.all([
      report(() => jobs.nextDue()),
      report(() => nextReminderAt()),
    ])
    return nextWakeAt({ now: Date.now(), periodMs: 2_000, sources })
  }
}

async function report(nextDue: () => Promise<Date | null>): Promise<WakeReport | undefined> {
  try {
    const dueAt = await nextDue()
    if (dueAt === null) return { state: 'empty' }
    return dueAt.getTime() <= Date.now() ? { state: 'active' } : { state: 'scheduled', dueAt }
  } catch (error) {
    console.error('could not read the next due time', error)
    return undefined
  }
}
```

Catch a failed read as `report` does. `nextDueAt()` runs after every pass, and an error there skips the
re-arm. A `dueAt` in the past wakes at once, so report work that the next pass may not finish as
`active`, or it can wake again and again without a pause. New work still needs a `nudge`.

### Blocked work

`heldRetryDelayMs({ heldSince, now, baseMs, maxMs, deadlineAt })` says how long to wait before looking
again at work that cannot proceed yet, such as a delivery to an endpoint that is paused. It waits as long
as the work has been blocked so far, between `baseMs` and `maxMs`, so the waits double without a
stored counter. It never waits past `deadlineAt`, and returns 0 once that has passed.

```ts
const delay = heldRetryDelayMs({
  heldSince: delivery.blockedAt,
  now,
  baseMs: 60_000,
  maxMs: 6 * 3_600_000,
  deadlineAt: delivery.expiresAt,
})
if (delay === 0) await expireDelivery(delivery.id)
else await setNextCheck(delivery.id, now + delay)
```

Call it once per check, store `now + delay` and report that time as `dueAt`. Computing it afresh on
unrelated wakes would move the check further away each time.

### One alarm for several kinds of work

`retryGate(stored, now)` says whether a stored retry `{ attempts, eligibleAt }` may run in this wake. Until
`eligibleAt` it answers `{ due: false, attempts, eligibleAt }`: leave the stored value alone and report
`eligibleAt` as `dueAt`. A wake for other work then neither runs the retry early nor lengthens its wait.
With nothing stored it answers `{ due: true, attempts: 0 }`.

```ts
const gate = retryGate(await storage.get<StoredRetry>('export-retry'), now)
if (gate.due) {
  if (await exportOrders()) await storage.delete('export-retry')
  else await storage.put('export-retry', {
    attempts: gate.attempts + 1,
    eligibleAt: now + Math.min(3_600_000, 60_000 * 2 ** gate.attempts),
  })
}
```

Every returned time is a whole number that `setAlarm` accepts: at least 1 and at most the start of 2189,
the last year Workers support. A missing or non-finite value, an interval that is not positive, a
`maxMs` below `baseMs` or an unknown report throws `JobWakeError` with code `JOB_WAKE_INVALID_INPUT` and
the `field` at fault. `isJobWakeError` recognizes it by its shape.
