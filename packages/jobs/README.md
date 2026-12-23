# Jobs

More on the package page: [openprim.net/packages/jobs](https://openprim.net/packages/jobs)

The root entrypoint provides a typed Standard Schema job registry. Host queue adapters live
at `/cf-queues`, `/do-runner`, `/outbox` and `/db-poll`. Domain handlers own idempotency and
provider interactions; this package does not turn a retried external call into exactly-once
delivery or authenticate HTTP requests.

The root, `/cf-queues`, `/do-runner` and `/wake` work without a database. The other entries keep jobs in
PostgreSQL through Drizzle, so your project needs `drizzle-orm` too. `/db-poll/leases` and `/retry` also take a client of
`@openprim/db`, because they need its transactions:

| Import | Install |
| --- | --- |
| `@openprim/jobs/db-poll` | `npm install drizzle-orm` |
| `@openprim/jobs/outbox` | `npm install drizzle-orm` |
| `@openprim/jobs/db-poll/leases` | `npm install drizzle-orm @openprim/db` |
| `@openprim/jobs/retry` | `npm install drizzle-orm @openprim/db` |

`pushSchema(db)` from `/db-poll` and `/outbox` creates their table, once. With Drizzle Kit, export `jobsTable` and `outboxTable` from
your schema file instead.

## Run a job once

A queue can deliver the same job twice. `idempotency` skips the second one and logs that. Its `key` is a function of the job, and
`store` keeps the keys of the jobs that have run:

```ts
import { consume } from '@openprim/jobs/cf-queues'

await consume(registry, batch, env, {
  idempotency: { key: (job) => `${job.type}:${(job.payload as { orderId: string }).orderId}`, store },
})
```

The function gets the payload as the schema returns it, with its new names and defaults, and is not asked when the schema refuses the
payload. When it returns nothing, the job is not skipped. The key has to be different for each job, or only the first one runs.

With `consume` and `dispatchOutboxRow` the function also gets the ID of the message or the row. `key: (_job, id) => id` skips a
message that comes again, but not the same job in a second message. The jobs of `JobRunnerDO` have no ID. `dispatch` runs one job
per call, so there the key can be a text too.

Keep a key for as long as its job can come back. The registry calls `store.mark(key)` without a time, so the store decides:

| Where the job comes from | Keep its key for at least |
| --- | --- |
| Cloudflare Queues | The message retention period of the queue, which can be up to 14 days. Add the one of the dead-letter queue if you send its messages back |
| The outbox | Until `processed_at` is set. From then on the row itself says that it has run |
| Your own code sends the same job again | The longest time after which it can do so |

A key that goes earlier lets the job run a second time. Two deliveries at the same moment can both run too, so handlers still have
to bear a second run.

## Send a row of the outbox to the queue

Save the row together with your own change, and send its ID once both are saved:

```ts
import { enqueueOutbox, insertOutboxRow } from '@openprim/jobs/outbox'

const row = await db.transaction(async (tx) => {
  await placeOrder(tx, order)
  return insertOutboxRow(tx, { aggregateType: 'order', aggregateId: order.id, eventType: 'order.placed', payload: { orderId: order.id } })
})
context.waitUntil(enqueueOutbox(env.OUTBOX, row.id))
```

**On Workers, pass the promise to `waitUntil`.** Without it, the sending can be cut off when the request ends. `enqueueOutbox` never
throws. If the row does not reach the queue, that is logged and the row stays unprocessed, so read such rows from time to time.

## Jobs that nobody can run

A job whose type is not registered, or whose payload its schema refuses, never reaches a handler. By default it is over: the
registry logs it, calls `onTerminalFailure` and lets the queue forget it. More attempts would not repair the payload, and in a
queue that runs one job at a time it would hold up all the others.

```ts
await consume(registry, batch, env, {
  onTerminalFailure: async (error, env, job) => {
    await saveFailedJob(env, { job, reason: error.code ?? error.message })
  },
})
```

`error.code` is `JOB_TYPE_UNKNOWN` or `JOB_PAYLOAD_INVALID` for these jobs, and `error.cause` has what the schema said. Nobody has
checked `job.payload` then. A `TerminalJobError` from your own handler arrives in the same place without a code.

`strict: true` logs the job and throws instead, so that it can be tried again. `onTerminalFailure` is not called. Choose it when a new
job type can arrive before the code that handles it, and make sure that the attempts end:

- **Cloudflare Queues:** give the queue a limit of attempts and a dead-letter queue. Without a dead-letter queue the job is deleted
  at the limit, and the log is the only trace of it.
- **The outbox:** `dispatchOutboxRow` throws and leaves the row as it is. Raise `retry_count` in your own code, after the transaction
  that failed, set `failed_at` at your limit, and do not select rows that have it.
- **`JobRunnerDO`:** the runner asks `pullNext()` again 1.5 s later. If that returns the same job, all others wait behind it. Count in
  `pullNext()` how often you have handed a job out, and put it aside at your limit.

The same goes for a handler that throws. `consume` logs that and asks the queue to send the message again.

The log lines name a job by its type and the ID of the message or the row. With `dispatch`, give the ID in `id`. A payload that the
schema refuses is logged with the names of its top fields, and an error in `consume` with its name. Values, keys and error messages
stay out of these lines, because they can hold personal data. If you need more, log it in your handler or in `onTerminalFailure`.

## Scheduled retries and transactional delivery

`@openprim/jobs/retry` stores each delivery as a native job. Use `insertRetryJob` in the
same database transaction as the business change. For an outbox-style delivery, put the
event type and payload in that job and use its stable ID as the delivery idempotency key.
Register the existing jobs schema and install the optional lease schema before starting a
worker. Existing queue-backed outbox rows and adapters can continue to handle their own
deliveries in the separate outbox table. Every worker consuming the retry runner's jobs
table must use the leased job APIs.

`runRetryJob` recovers one abandoned lease, claims one due job, and commits the claim before
calling the handler. A handler that returns no value completes the job. It can return
`{ errorCode, retryAt }` to record a transient failure and persist an explicit retry time,
such as a deadline supplied by a provider. Omit `retryAt` to use the native exponential
backoff. A thrown handler error uses the native backoff and stores a fixed error code.
The existing attempt limit still applies. Keep the original lease identity and provider
idempotency key for long-running or retried work.

`nextRetryWakeAt` returns the earliest pending job or lease-expiry time, or null while the
runner is idle. Read it after running an attempt and after receiving a job notification.
Schedule a one-shot wake for that instant and run one attempt when it fires. A future retry
wakes at its stored deadline. The idle runner waits for a new notification.

With `JobRunnerDO`, use its existing alarm and earliest-wake methods. Supply the worker
database, stable worker ID and handler from the host.

```ts
import { JobRunnerDO } from '@openprim/jobs/do-runner'
import { nextRetryWakeAt, runRetryJob } from '@openprim/jobs/retry'

class RetryAlarm extends JobRunnerDO<Env> {
  protected async pullNext() { return null }
  protected async hasBacklog() { return false }

  protected override async runNext() {
    await runRetryJob(db, { workerId, leaseSeconds: 60 }, handleJob)
  }

  protected override async nextDueAt() {
    return (await nextRetryWakeAt(db))?.getTime() ?? null
  }

  async onJobNotification() {
    const due = await this.nextDueAt()
    if (due !== null) await this.nudge(due)
  }
}
```

Hosts own delivery of wake notifications. With PostgreSQL, call
`pg_notify('job_ready', '')` in the business transaction after inserting the job.

```ts
import { sql } from 'drizzle-orm'
import { insertRetryJob } from '@openprim/jobs/retry'

await db.transaction(async (tx) => {
  await updateOrder(tx, orderId)
  await insertRetryJob(tx, { type: 'order.changed', payload: { orderId } })
  await tx.execute(sql`SELECT pg_notify('job_ready', '')`)
})
```

Use a dedicated connection for `LISTEN job_ready`. On startup and reconnect, commit the
subscription before reading `nextRetryWakeAt`, then read it again on each notification.
This catches rows committed during a disconnect. Retry a failed relay or reconnect and
reconcile. When relaying a durable event to a separate alarm service, acknowledge it
after that service accepts the deadline. A standalone post-commit call can fail after
the job commits, so it needs a durable notification or catch-up path.

## When a Durable Object runner wakes

`JobRunnerDO` runs one unit of work per alarm, then re-arms at `nextDueAt()`. Override `nextDueAt()`
with the earliest due time of the remaining work whenever the host can read it, and call `nudge(at)`
when earlier work arrives. The runner then sleeps until exactly that moment, so jobs scheduled to the
second start on time and an idle runner costs nothing. `nextWakeAt` below works that time out.

The default `nextDueAt()` only knows that `hasBacklog()` is true, and re-arms after `REARM_DELAY_MS` (1.5 s)
while it is. That is prompt, but a backlog that holds only later work wakes the object up to 57,600 times
a day. A host that cannot read the due time can trade promptness for fewer wakes with `maxIdleDelayMs()`:

```ts
class DigestRunner extends JobRunnerDO<Env> {
  // These jobs are scheduled to the minute, so starting up to a minute late is fine.
  protected override maxIdleDelayMs() { return 60_000 }
}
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

`hasBacklog()` should be true while any work remains, work due later included. The default re-arm stops
once it is false, and only one alarm is stored: `nudge(at)` does nothing while an earlier one is pending.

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
import { nextRetryWakeAt, runRetryJob } from '@openprim/jobs/retry'
import { nextWakeAt, type WakeReport } from '@openprim/jobs/wake'

class OrderAlarm extends JobRunnerDO<Env> {
  protected async pullNext() { return null }
  protected async hasBacklog() { return false }

  protected override async runNext() {
    await runRetryJob(db, { workerId, leaseSeconds: 60 }, handleJob)
    await sendDueReminders()
  }

  protected override async nextDueAt() {
    const sources = await Promise.all([
      report(() => nextRetryWakeAt(db)),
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

## Optional database leases

`@openprim/jobs/db-poll/leases` composes the existing native database poller with
renewable worker ownership and expired-attempt recovery. Register `leasedJobsSchema`, create
the jobs table with `pushSchema` from `/db-poll`, then run `pushJobLeasesSchema` during explicit database setup.
It adds only `job_lease`; original job storage and old entrypoints are unchanged. Imports of
only `/db-poll` do not include the optional lease runtime.

Claim with `claimJobLeases(tx, {workerId, limit, leaseSeconds})` in a transaction from
`@openprim/db`. It returns each job plus its token, worker identity and expiry.
Run the handler only AFTER that transaction commits. Renew using `renewJobLease` while work
is active. Complete with `completeLeasedJob` or report a known safe code to `failLeasedJob`,
each in a new authentic transaction. Failure uses the original poller's attempt counting,
backoff and failure limit. Lease duration is5..3600seconds and batch limit1..100.

The worker must retain the ORIGINAL job/token/worker tuple. Do not treat a worker name alone
as authority after restart. A stale, expired or replaced token produces `JOB_LEASE_LOST`;
it cannot complete, retry or revive another attempt. Repeated completion/failure with a
released tuple is also lost. Renewal cannot shorten its current valid expiry.

Use `recoverExpiredJobLeases(tx,{limit})` to charge an abandoned attempt through native
failure/retry. Recovery preserves backoff rather than immediately retrying indefinitely.
It skips actually locked jobs and ignores processing rows that have no lease. The host must
consistently use leased APIs for leased work; unguarded legacy completion is not a supported
concurrent ownership mechanism. Existing unleased consumers remain unchanged.

Lease expiry does NOT cancel an already-running provider call. Handlers must keep their
original source/provider idempotency keys and reconcile uncertain outcomes through their
native owners. Losing a lease means stop dispatching further work and do not mark that old
attempt complete. The host's timer/connection/worker lifecycle remains explicit and must
be tested independently. No provider call belongs inside the job claim transaction.

Inputs are copied before awaits. Job rows claimed here require finite native dates,
attempts below the configured maximum, and maxAttempts1..32. Failure codes accept only
bounded uppercase identifiers; raw errors, payloads and credentials are never copied into
lease error messages. Unknown persistence failures become `JOB_LEASE_INTEGRITY`; do not
catch a failed nested effect inside an outer transaction and attempt to commit other work.

A malformed job that goes through the root registry is over, and `dispatch` returns. Pass
`onTerminalFailure` to record it, or `strict: true` to get an error, rather than infer success
from the return. The lease functions do not use the registry.

## Explicit review of a terminal failure

`retryFailedJob(tx, { jobId, expectedAttempts })` from `/db-poll/leases` queues the same
failed job for exactly one further attempt. Keep the actual observed attempt count and
check operator authority first. It preserves original payload/ID and failure history and
does not run a handler, reset attempts or revive a stale lease. Normal automatic backoff
and current worker fencing are unchanged. Missing/currently nonfailed jobs return null;
a later failure with a different attempt count is a conflict. At32 lifetime attempts, the
explicit retry limit fails closed. Investigate the original source instead of resetting it.
Pass the host's real transaction when an atomic administrator audit is required.
