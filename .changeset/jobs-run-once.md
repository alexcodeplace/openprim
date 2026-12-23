---
"@openprim/jobs": minor
---

Every job of a batch runs, and jobs that nobody can run can be seen.

- The `key` of `idempotency` can be a function of the job, such as `(job) => 'mail:' + (job.payload as Mail).orderId`. **If you pass a text to `consume` or `JobRunnerDO`, change it to a function.** The text was one key for all jobs, so only the first one ran and the others were acknowledged without running.
- Until you change it, `consume` adds the ID of the message to the text. Every message runs, and one that comes again is skipped. If you made the text from the only message of a batch, use the function to skip the same job in two messages as before.
- `JobRunnerDO` runs every job when it gets a text, and logs a warning, because its jobs have no ID. If your runner has a single job, `key: () => 'text'` skips it as before.
- `onTerminalFailure` also gets the jobs with an unknown type or a payload that the schema refuses. `error.code` is `JOB_TYPE_UNKNOWN` or `JOB_PAYLOAD_INVALID`. If you have such a function, make sure that it can bear a payload that nobody has checked. These jobs are still acknowledged.
- `strict: true` also throws for a payload that the schema refuses. It did so only for an unknown type.
- A schema that answers `{ value, issues: undefined }` accepts the payload.
