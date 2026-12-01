# Jobs

The root entrypoint provides a typed Standard Schema job registry. Host queue adapters live
at `/cf-queues`, `/do-runner`, `/outbox` and `/db-poll`. Domain handlers own idempotency and
provider interactions; this package does not turn a retried external call into exactly-once
delivery or authenticate HTTP requests.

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

## Optional database leases

`@openprim/jobs/db-poll/leases` composes the existing native database poller with
renewable worker ownership and expired-attempt recovery. Register `leasedJobsSchema`, install
the original jobs table, then run `pushJobLeasesSchema` during explicit database setup.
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

The root registry retains its documented malformed-message acknowledgement semantics.
A worker requiring durable failure visibility should validate its known envelope before
registry dispatch, rather than infer success solely because a malformed dispatch returned.
The lease capability does not silently change that existing registry contract.

## Explicit review of a terminal failure

`retryFailedJob(tx, { jobId, expectedAttempts })` from `/db-poll/leases` queues the same
failed job for exactly one further attempt. Keep the actual observed attempt count and
check operator authority first. It preserves original payload/ID and failure history and
does not run a handler, reset attempts or revive a stale lease. Normal automatic backoff
and current worker fencing are unchanged. Missing/currently nonfailed jobs return null;
a later failure with a different attempt count is a conflict. At32 lifetime attempts, the
explicit retry limit fails closed. Investigate the original source instead of resetting it.
Pass the host's real transaction when an atomic administrator audit is required.
