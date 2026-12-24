---
"@openprim/jobs": minor
---

Every job runs, and jobs that are skipped or that nobody can run can be seen.

- **If you pass a text as the `key` of `idempotency` to `consume`, `dispatchOutboxRow` or `JobRunnerDO`, change it to a function of the job**, such as `(job) => 'mail:' + (job.payload as Mail).orderId`. TypeScript asks for it. The text was one key for all jobs, so only the first one ran and the others were taken as done. If you made a different text for each call, return the same text from the function, and the keys in your store stay valid.
- Plain JavaScript can still pass a text and gets a warning in the log. `consume` and `dispatchOutboxRow` add the ID of the message or the row to it: each one runs, and one that comes again is skipped, but the same job with another ID is not. `JobRunnerDO` has no ID to add and runs every job.
- The function gets the payload as the schema returns it. With `consume` and `dispatchOutboxRow` it gets the ID as its second argument. `dispatch` runs one job per call and takes a text or a function.
- The log names each job that is skipped or fails, by its type and the ID of the message or the row. With `dispatch`, give the ID in the new option `id`. `consume` also logs a handler that throws, and `enqueueOutbox` a row that did not reach the queue. Payloads, keys and error messages stay out of these lines, because they can hold personal data. What the schema said about a payload is in `error.cause` of `onTerminalFailure`, and no longer in the log.
- `onTerminalFailure` also gets the jobs with an unknown type or a payload that the schema refuses. `error.code` is `JOB_TYPE_UNKNOWN` or `JOB_PAYLOAD_INVALID`. If you have such a function, make sure that it can bear a payload that nobody has checked. These jobs are still acknowledged.
- `strict: true` also throws for a payload that the schema refuses. It did so only for an unknown type. The job is logged before. The README says how to end the attempts in a queue, in the outbox and in `JobRunnerDO`.
- `enqueueOutbox` returns a promise that never rejects. On Workers, pass it to `waitUntil`, because the sending can be cut off when the request ends.
- A schema that answers `{ value, issues: undefined }` accepts the payload.
