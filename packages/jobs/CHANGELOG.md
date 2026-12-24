# @openprim/jobs

## 0.5.0

### Minor Changes

- 90e39ce: Every job runs, and jobs that are skipped or that nobody can run can be seen.
  
  - **If you pass a text as the `key` of `idempotency` to `consume`, `dispatchOutboxRow` or `JobRunnerDO`, change it to a function of the job**, such as `(job) => 'mail:' + (job.payload as Mail).orderId`. TypeScript asks for it. The text was one key for all jobs, so only the first one ran and the others were taken as done. If you made a different text for each call, return the same text from the function, and the keys in your store stay valid.
  - Plain JavaScript can still pass a text and gets a warning in the log. `consume` and `dispatchOutboxRow` add the ID of the message or the row to it: each one runs, and one that comes again is skipped, but the same job with another ID is not. `JobRunnerDO` has no ID to add and runs every job.
  - The function gets the payload as the schema returns it. With `consume` and `dispatchOutboxRow` it gets the ID as its second argument. `dispatch` runs one job per call and takes a text or a function.
  - The log names each job that is skipped or fails, by its type and the ID of the message or the row. With `dispatch`, give the ID in the new option `id`. `consume` also logs a handler that throws, and `enqueueOutbox` a row that did not reach the queue. Payloads, keys and error messages stay out of these lines, because they can hold personal data. What the schema said about a payload is in `error.cause` of `onTerminalFailure`, and no longer in the log.
  - `onTerminalFailure` also gets the jobs with an unknown type or a payload that the schema refuses. `error.code` is `JOB_TYPE_UNKNOWN` or `JOB_PAYLOAD_INVALID`. If you have such a function, make sure that it can bear a payload that nobody has checked. These jobs are still acknowledged.
  - `strict: true` also throws for a payload that the schema refuses. It did so only for an unknown type. The job is logged before. The README says how to end the attempts in a queue, in the outbox and in `JobRunnerDO`.
  - `enqueueOutbox` returns a promise that never rejects. On Workers, pass it to `waitUntil`, because the sending can be cut off when the request ends.
  - A schema that answers `{ value, issues: undefined }` accepts the payload.
- b30196f: Every package that keeps tables in Postgres can create them now, as the shop packages do:
  
  ```ts
  import { pushSchema } from '@openprim/audit'
  
  await pushSchema(db) // creates what is missing, and can run again
  ```
  
  | Import | Tables |
  | --- | --- |
  | `@openprim/affiliate` | links, referrals, entries, enrollments, payouts, transfers, fraud events |
  | `@openprim/audit` | `audit_log` |
  | `@openprim/auth/engine-custom` | `auth_users`, `user_sessions`, `service_tokens` |
  | `@openprim/auth/api-keys` | `api_keys` |
  | `@openprim/auth/oauth-provider` | `oauth_clients`, `oauth_codes`, `oauth_tokens` |
  | `@openprim/auth/engine-better-auth` | `platform_accounts`, `session`, `account`, `verification`, `jwks` |
  | `@openprim/auth/oidc-provider-better-auth` | the ones of the engine, and the seven for `oauth_…` |
  | `@openprim/entitlements` | `entitlements`, `entitlement_tier_grants` |
  | `@openprim/helpdesk` | `support_messages`, `support_state_transitions`, `support_attachments`, `sla_policies` |
  | `@openprim/jobs/db-poll`, `@openprim/jobs/outbox` | `jobs`, `outbox` |
  | `@openprim/ledger`, `@openprim/ledger/vesting` | `ledger_entries`, `wallet_balances`, `ledger_entry_vesting`, `wallet_vesting` |
  | `@openprim/menus` | `menus`, `menu_items` |
  | `@openprim/notifications/inbox` | `notifications` |
  | `@openprim/record-store/querier` | `record_store` |
  | `@openprim/tenancy/rbac-triad` | `tenancy_roles`, `tenancy_permissions`, `tenancy_role_permissions` |
  
  Several servers can call it at the same moment. It stops with an error before it changes anything in an `auth_users` or `oauth_codes` table that isn't ours.
  
  With Drizzle Kit you don't need it. The functions that return SQL text stay.

## 0.4.0

### Minor Changes

- 62793f9: Installing `@openprim/jobs` no longer installs `@openprim/db` and `drizzle-orm`. If you use `/db-poll`, `/db-poll/leases`, `/outbox` or `/retry`, or your own code imports one of the two, run `npm install drizzle-orm @openprim/db` unless your `package.json` already lists them.
  
  Without an active transaction, the functions of `/db-poll/leases` and `/retry` throw their own copy of `TransactionCapabilityError`. Recognize it with `isTransactionCapabilityError(error)` or `error.code === 'transaction-capability'`, because `instanceof` with the class from `@openprim/db` is now false.

## 0.3.2

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/db@0.3.2

## 0.3.1

### Patch Changes

- 4c833f6: Installs `@standard-schema/spec` along with the package, so its types resolve in your project.
- de03bed: Add a description, so you can see what the package does on npm.
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/db@0.3.1

## 0.3.0

### Minor Changes

- 8d02d45: `@openprim/jobs/do-runner`: a `JobRunnerDO` can set how long it may wait while nothing is ready. Override the new `maxIdleDelayMs()`, and the default `nextDueAt()` doubles its delay from `REARM_DELAY_MS` (1.5 s) up to that limit for each tick in a row that found nothing; a tick that found work, or that threw, goes back to 1.5 s. The limit is also how late a job scheduled for later can start, so it depends on the jobs: a minute can suit jobs scheduled to the minute, not jobs scheduled to the second. **Runners that do not set it are unchanged**: they tick every 1.5 s while `hasBacklog()` is true. Overriding `nextDueAt()` with the earliest due time stays exact.
  
  With a limit above 1.5 s, `nudge()` without an argument brings a backed-off alarm forward to now, also on a fresh instance after an eviction, but never closer than 1.5 s after the last tick, so a `nudge()` on every request wakes the runner no more often than before. If the alarm it moves was set by `nudge(at)`, its time is remembered in memory and armed again.
  
  `@openprim/notifications-react`: `useNotifications({ pollMs })` no longer polls from a hidden tab. A poll that comes due while the tab is hidden is sent once when the tab is visible again, and polling continues every `pollMs` from there. A poll that comes due while the last one is unanswered is skipped, so there is never more than one poll request at a time. In a visible tab the schedule is unchanged. A client whose `unreadCount()` throws synchronously now sets `error` instead of raising an uncaught exception.
- ea5991c: Add `@openprim/jobs/wake`: pure functions that decide when a job runner or an alarm wakes next. `nextWakeAt` takes a report from each source of work (`active`, `scheduled` with `dueAt`, `empty`, or `undefined` when the source cannot say) and returns the next wake in epoch milliseconds, or null when every source is empty, so an idle `JobRunnerDO` sets no alarm and a job due in an hour causes one wake. An optional `maxIdleMs` adds a safety wake for an idle owner. `heldRetryDelayMs` spaces out the checks of blocked work: the wait doubles between `baseMs` and `maxMs` without a stored counter and never passes the deadline. `retryGate` keeps a stored retry from running early, or waiting longer, when a shared alarm wakes for other work. Invalid input throws `JobWakeError` (`JOB_WAKE_INVALID_INPUT`, structural guard `isJobWakeError`). Existing entrypoints are unchanged.

### Patch Changes

- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
  - @openprim/db@0.3.0

## 0.2.0

### Minor Changes

- a6d86c2: `JobRunnerDO`: `nudge(at)` makes sure an alarm is pending no later than `at`, and `alarm()` re-arms at the new overridable
  `nextDueAt()` (default unchanged: `REARM_DELAY_MS` from now while any backlog remains). A runner whose backlog holds work due
  later returns its earliest due time and sleeps until then, instead of waking every `REARM_DELAY_MS` to find nothing due.
- a84e4be: Add `@openprim/jobs/retry` for transactional job insertion, fenced attempts, and event-driven
  wakes. A handler can persist an explicit retry deadline or use the existing attempt-based backoff.
  The next wake is the earliest pending deadline or lease expiry.

### Patch Changes

- a92289a: Every export of these packages now also has a `"default"` condition pointing at the same ESM file as `"import"`. CommonJS-based loaders, such as the one drizzle-kit uses to read schema files, can now resolve them (with only `"import"` they failed with `ERR_PACKAGE_PATH_NOT_EXPORTED`). ESM consumers are unaffected.
- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/db@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.1.2

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.1.1

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

### 0.1.0

#### Minor Changes

- 0aefe5a: Add deliberate bounded retry of a terminal original leased job, preserving its payload, attempt history and native worker fencing.
- 5baae38: Add optional database job leases over the existing poller, with stale-owner fencing, monotone renewal and bounded native crash recovery.

#### Patch Changes

- `db` (0.6.1)

### 0.0.6

#### Patch Changes

- Updated dependencies [04866bc]
  - `db` (0.6.0)

### 0.0.5

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)

### 0.0.4

#### Patch Changes

- 801cad3: Preserve adopter compatibility while validating the modernization against newer peer majors: Google GenAI 1/2, Cloudflare Workers types 4/5, ioredis 5/6, Postmark 4/5, and web-vitals 4-6. The implementation remains compatible with both the previous supported peer line and the newly tested line instead of forcing an unnecessary breaking peer floor.
- Updated dependencies [1fd8651]
  - `db` (0.4.0)

### 0.0.3

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)

### 0.0.2

#### Patch Changes

- Updated dependencies [f895518]
  - `db` (0.2.0)

### 0.0.1

#### Patch Changes

- d72b1ba: Initial publish — first versioned release.
- Updated dependencies [d72b1ba]
  - `db` (0.0.1)
