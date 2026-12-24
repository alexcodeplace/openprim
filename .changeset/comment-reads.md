---
"@openprim/comments": minor
"@openprim/db": minor
---

Comments work on D1: pass the D1 client. `pushSchema(db)` creates the table, on Postgres and on D1, and `commentsD1Sql()` gives the statements for a D1 migration file.

`getById` returns published comments. Pass the signed-in actor to also get that person's own comments, and a moderator to get any comment, as `list` already works. An edit by anyone but a moderator puts a published comment back to `pending`, so approve it again or run `moderate` on it.

The `scope` option limits every read and change to your own SQL condition over the comments table. Anything but SQL is refused. `edit` and `setStatus` throw `CommentNotFoundError` for a comment that is removed meanwhile, and `remove` works also when a reply arrives at the same moment.

**What you have to do:** if your moderation screen reads a comment with `getById`, pass the moderator: `getById(db, moderator, id)`. If you pass `scope`, make sure it is a Drizzle `sql` condition.

`@openprim/db/sqlite/d1` has the type `PortableQuerier`, for functions that take a PostgreSQL client or a D1 client, and `@openprim/db/locking` has `isD1Client`.
