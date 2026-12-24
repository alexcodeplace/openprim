# @openprim/comments

## 0.3.0

### Minor Changes

- 71f90fd: Comments work on D1: pass the D1 client. `pushSchema(db)` creates the table, on Postgres and on D1, and `commentsD1Sql()` gives the statements for a D1 migration file.
  
  `getById` returns published comments. Pass the signed-in actor to also get that person's own comments, and a moderator to get any comment, as `list` already works. An edit by anyone but a moderator puts a published comment back to `pending`, so approve it again or run `moderate` on it.
  
  The `scope` option limits every read and change to your own SQL condition over the comments table. Anything but SQL is refused. `edit` and `setStatus` throw `CommentNotFoundError` for a comment that is removed meanwhile, and `remove` works also when a reply arrives at the same moment.
  
  **What you have to do:** if your moderation screen reads a comment with `getById`, pass the moderator as the third argument. If you pass `scope`, make sure it is a Drizzle `sql` condition.
  
  `@openprim/db/sqlite/d1` has the type `PortableQuerier`, for functions that take a PostgreSQL client or a D1 client, and `@openprim/db/locking` has `isD1Client`.
- cab5e36: Delete what hangs on a record that you delete: `removeTarget(db, target, moderator)` deletes its comments, and `removeTranslations(db, { entityType, entityId })` its translations. On PostgreSQL, call them in the same transaction.
  
  `list` and `listForModeration` of comments also give the `total` when you ask `withTotal: true`.

### Patch Changes

- Updated dependencies [2458cf4]
- Updated dependencies [71f90fd]
- Updated dependencies [3eabd21]
- Updated dependencies [4a081aa]
- Updated dependencies [62d6097]
  - @openprim/db@0.4.0
  - @openprim/ai@0.2.4

## 0.2.5

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
  - @openprim/ai@0.2.3

## 0.2.4

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/ai@0.2.2
  - @openprim/db@0.3.2

## 0.2.3

### Patch Changes

- A signed-in author has to be the actor who posts the comment. To import comments of other people, post them as an actor with `canModerate`. The link of an author has to use http or https; stored links that do not are left out when you read a comment.

## 0.2.2

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/db@0.3.1
  - @openprim/ai@0.2.1

## 0.2.1

### Patch Changes

- Updated dependencies [3c593b9]
- Updated dependencies [cd02914]
- Updated dependencies [2ed560c]
- Updated dependencies [6b0b58f]
- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
- Updated dependencies [8567d13]
  - @openprim/ai@0.2.0
  - @openprim/db@0.3.0

## 0.2.0

### Minor Changes

- 95f057e: Add actor-scoped per-target batch counts and a grouped query for sorting authorized targets by comment count on D1 and Postgres.

### Patch Changes

- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/db@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.2.5

#### Patch Changes

- Updated dependencies [9e25c85]
  - `ai` (0.6.0)

### 0.2.4

#### Patch Changes

- Updated dependencies [c841ac2]
  - `ai` (0.5.0)

### 0.2.3

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.2.2

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

### 0.2.1

#### Patch Changes

- Updated dependencies [095e0bd]
  - `ai` (0.4.0)

### 0.2.0

#### Minor Changes

- 6fabbe2: Harden shared evaluation policy and explicit Cloudflare REST transport. Add the privacy-safe comments decision bridge, bounded classifier control and atomic snapshot reclassification. Remove the pre-1.0 AiClassifyClient/aiModerator exports in favor of the shared evaluation adapter.

#### Patch Changes

- Updated dependencies [6fabbe2]
  - `ai` (0.3.0)

### 0.1.4

#### Patch Changes

- Updated dependencies [04866bc]
  - `db` (0.6.0)

### 0.1.3

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)

### 0.1.2

#### Patch Changes

- Updated dependencies [1fd8651]
  - `db` (0.4.0)

### 0.1.1

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)

### 0.1.0

#### Minor Changes

- 3a08f33: Add `listForModeration(db, query, actor)` — a cross-target, status-filtered, keyset-paginated moderation queue. `actor.canModerate` is required unconditionally (fail-closed even for published rows); default `status=['pending']`, default `order='newest'`. The shipped `list`/`count` remain target-scoped. Adds a `(status, created_at_ms, seq)` index (`commentsTableSql` — additive `CREATE INDEX IF NOT EXISTS`).

### 0.0.2

#### Patch Changes

- Updated dependencies [f895518]
  - `db` (0.2.0)
