---
"@openprim/jobs": minor
---

One way to run jobs: `createJobs`. A job is saved in your own transaction, runs again when it fails, and is kept as failed when it never works. Before, there were four ways in, and a job whose type nobody knew or whose data did not fit counted as done.

```ts
const jobs = createJobs({ db, handlers: { 'order.receipt': { schema, run: ({ orderId }, job) => sendReceipt(orderId, job.id) } } })

await db.transaction(async (tx) => {
  await placeOrder(tx, order)
  await jobs.add(tx, 'order.receipt', { orderId })
})
await jobs.run() // everything that is due
```

New are `jobs.cancel`, `jobs.failed`, `jobs.retry` and `jobs.nextDue`, a time for later with `{ at }`, and D1.

`@openprim/db` is now a dependency of `@openprim/jobs`, so it comes along when you install it.

## What waits in your tables still runs

- **The table `jobs`:** `jobs.run()` takes what waits there, with the tries that are left. Jobs that an old server was running get 15 more minutes to come to their end there, and then start again. Call `pushSchema(db)` once, or with Drizzle Kit make a migration: the table gets the index `jobs_due_idx` and no other change.
- **The table `outbox`:** pass `outbox: true` to `createJobs`. It runs every row whose `processed_at` is empty and whose event type has a handler, also when `failed_at` is set. **If you gave a row up yourself, set its `processed_at` before the update.** The job keeps the ID of the row, and the row stays there as processed. Leave the setting on for as long as something still writes there.
- **Cloudflare Queues:** the messages stay `{ type, payload }`. If you sent `{ outboxId }`, call `jobs.run()` when such a message comes.
- **The table `job_lease`** is not used any more. You can drop it.

Stop the old servers before you start the new ones, if a job must not run twice. A handler has to bear a second run in any case, because a server can stop in the middle.

## `@openprim/jobs`

| Before | After |
| --- | --- |
| `const registry = createJobRegistry<Env>()`, `registry.register(type, schema, (env, payload) => …)` | `createJobs({ db, handlers: { [type]: { schema, run: (data, job) => … } } })`, or `defineJobs({ [type]: { schema, run } })` for handlers in a file of their own |
| `registry.dispatch(env, { type, payload })` | `await jobs.add(db, type, payload)`, `await jobs.run()` |
| `strict: true` | always so: a job that nobody can run has failed |
| `onTerminalFailure(error, env, job)` | `onError(error, job)`, with `job.final`. It gets every failed try |
| `idempotency` in `dispatch` | not needed: `jobs.run()` runs a job once, and `jobs.add(db, type, data, { id })` adds it once |
| `error.code` of a `TerminalJobError` | a `JobRejectedError` with the same codes, `JOB_TYPE_UNKNOWN` and `JOB_PAYLOAD_INVALID` |
| `JobEnvelope`, `IdempotencyStore`, `QueueMessage`, `QueueBatch` | the same from `@openprim/jobs/cf-queues` |
| `JobRegistry`, `JobKey`, `DispatchOpts`, `ManyJobsOpts` | removed. `JobHandlers` and `QueuedJobsOptions` take their place |

## `/db-poll`, `/db-poll/leases` and `/retry` are removed

| Before | After |
| --- | --- |
| `pushSchema`, `jobsTable`, `jobsSchema` from `@openprim/jobs/db-poll` | the same from `@openprim/jobs` |
| `db.insert(jobsTable).values({ type, payload, scheduledFor, maxAttempts })` | `jobs.add(tx, type, data, { at })`, and `tries: maxAttempts` beside `run`. With that, jobs that wait also keep their waiting times, up to a day |
| `insertRetryJob(tx, { id, type, payload, scheduledFor, maxAttempts })` | `jobs.add(tx, type, data, { id, at })`, which gives you the ID and not the row |
| `claim(db, { limit })`, your handler, `markJobCompleted(db, id)` or `requeueAfterFailure(db, id, error)` | `jobs.run({ limit })` |
| `runRetryJob(db, { workerId, leaseSeconds }, handler)` | `jobs.run({ limit: 1 })`, with `maxSeconds` in `createJobs`. Without `limit`, it runs everything that is due |
| `{ errorCode, retryAt }` as the answer of a handler | `{ again: retryAt }`, which does not use up a try, or throw |
| `nextRetryWakeAt(db)` | `jobs.nextDue()` |
| `retryFailedJob(tx, { jobId, expectedAttempts })` | `jobs.retry(jobId)`, which gives 5 more tries and not one |
| `pushJobLeasesSchema`, `jobLeasesTable`, `leasedJobsSchema`, `LeasedJobsSchema` | removed, with the table |
| `claimJobLeases`, `renewJobLease`, `completeLeasedJob`, `failLeasedJob`, `recoverExpiredJobLeases` | `jobs.run()`. A job whose server stopped starts again when `maxSeconds` are over |
| `JobLeaseError`, `isJobLeaseError`, `JobLeaseErrorCode` | removed |
| `JobRow`, `NewJobRow`, `JobLease`, `JobLeaseTarget`, `LeasedJob`, `ClaimJobLeasesInput`, `RecoverJobLeasesInput`, `RetryFailedJobInput`, `RetryJobInput`, `RetryJobWorker`, `RetryJobFailure`, `RetryJobRun` | removed. A row is `typeof jobsTable.$inferSelect` |

## `@openprim/jobs/outbox`

| Before | After |
| --- | --- |
| `insertOutboxRow(tx, { aggregateType, aggregateId, eventType, payload })` | `jobs.add(tx, eventType, payload)`. The old call stays for packages that still write there |
| `enqueueOutbox(queue, row.id)` | `context.waitUntil(jobs.run())` |
| `dispatchOutboxRow(registry, db, row, env, options)` | `createJobs({ db, handlers, outbox: true }).run()` |
| `OutboxRow`, `NewOutboxRow` | `typeof outboxTable.$inferSelect`, `typeof outboxTable.$inferInsert` |

## `@openprim/jobs/cf-queues`

| Before | After |
| --- | --- |
| `consume(registry, batch, env, options)` | `consume(handlers, batch, options)` |
| A message whose type nobody knows or whose data does not fit was acknowledged | It goes back to the queue, and at the limit into the dead-letter queue. Give your queue one |
| `onTerminalFailure`, `strict` | `onError`, as above |
| `idempotency.key` as one text for all | a function of the job and its ID, such as `(job, id) => id`. If you made a different text for each call, return the same text, and the keys in your store stay valid |
| `enqueue(queue, body)` | `queue.send(body)` |
| `resolveQueue(bindings, name)`, `QueueBinding`, `QueueBindings` | `bindings[name]` |

## `@openprim/jobs/do-runner`

| Before | After |
| --- | --- |
| `new JobRunnerDO(storage, registry, env, options)` with `pullNext` and `hasBacklog` switched off for jobs in the database | `new JobRunnerDO(storage, jobs)` runs what is due and wakes for the next one. No class of your own needed |
| `super(storage, registry, env, options)` for a queue of your own | `super(storage, handlers, options)` |
| `class X extends JobRunnerDO<Env>`, `this.env`, `this.registry`, `this.dispatchOpts` | `class X extends JobRunnerDO`, and what you keep yourself |
| `pullNext()` gives `{ type, payload }` | `{ id, type, payload, attempt? }` |
| A job whose type nobody knows or whose data does not fit was over | `alarm()` throws, as for a handler that throws |

`/wake` stays as it is.
