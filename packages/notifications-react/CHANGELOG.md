# @openprim/notifications-react

## 0.1.6

### Patch Changes

- Updated dependencies [62793f9]
  - @openprim/notifications@0.3.0

## 0.1.5

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
  - @openprim/ui-primitives@0.2.3

## 0.1.4

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/notifications@0.2.4
  - @openprim/ui-primitives@0.2.2

## 0.1.3

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/notifications@0.2.2
  - @openprim/ui-primitives@0.2.1

## 0.1.2

### Patch Changes

- 8d02d45: `@openprim/jobs/do-runner`: a `JobRunnerDO` can set how long it may wait while nothing is ready. Override the new `maxIdleDelayMs()`, and the default `nextDueAt()` doubles its delay from `REARM_DELAY_MS` (1.5 s) up to that limit for each tick in a row that found nothing; a tick that found work, or that threw, goes back to 1.5 s. The limit is also how late a job scheduled for later can start, so it depends on the jobs: a minute can suit jobs scheduled to the minute, not jobs scheduled to the second. **Runners that do not set it are unchanged**: they tick every 1.5 s while `hasBacklog()` is true. Overriding `nextDueAt()` with the earliest due time stays exact.
  
  With a limit above 1.5 s, `nudge()` without an argument brings a backed-off alarm forward to now, also on a fresh instance after an eviction, but never closer than 1.5 s after the last tick, so a `nudge()` on every request wakes the runner no more often than before. If the alarm it moves was set by `nudge(at)`, its time is remembered in memory and armed again.
  
  `@openprim/notifications-react`: `useNotifications({ pollMs })` no longer polls from a hidden tab. A poll that comes due while the tab is hidden is sent once when the tab is visible again, and polling continues every `pollMs` from there. A poll that comes due while the last one is unanswered is skipped, so there is never more than one poll request at a time. In a visible tab the schedule is unchanged. A client whose `unreadCount()` throws synchronously now sets `error` instead of raising an uncaught exception.
- @openprim/notifications@0.2.1

## 0.1.1

### Patch Changes

- Updated dependencies [4b55706]
- Updated dependencies [40114b6]
- Updated dependencies [c4abba1]
- Updated dependencies [a92289a]
  - @openprim/ui-primitives@0.2.0
  - @openprim/notifications@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.0.8

#### Patch Changes

- Updated dependencies [ff85e16]
  - `ui-primitives` (0.8.0)

### 0.0.7

#### Patch Changes

- Updated dependencies [61d13d9]
  - `ui-primitives` (0.7.0)

### 0.0.6

#### Patch Changes

- Updated dependencies [5824112]
  - `ui-primitives` (0.6.0)
  - `notifications` (0.1.4)

### 0.0.5

#### Patch Changes

- Updated dependencies [73e9fb9]
  - `ui-primitives` (0.5.0)
  - `notifications` (0.1.3)

### 0.0.4

#### Patch Changes

- Updated dependencies [6f031c3]
  - `ui-primitives` (0.4.0)

### 0.0.3

#### Patch Changes

- Updated dependencies [30fd8b2]
- Updated dependencies [4ad3505]
  - `ui-primitives` (0.3.0)

### 0.0.2

#### Patch Changes

- Updated dependencies [c470a10]
  - `ui-primitives` (0.2.0)

### 0.0.1

#### Patch Changes

- Updated dependencies [f145c36]
- Updated dependencies [d323ab5]
- Updated dependencies [9bc0255]
- Updated dependencies [5b7cc44]
  - `notifications` (0.1.0)
  - `ui-primitives` (0.1.0)
