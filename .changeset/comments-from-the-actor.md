---
"@openprim/comments": minor
---

Comments have fewer calls, and all of them in the same order: the database, the person, then the rest. The author of a comment is who is signed in, so you say it once. Every call that writes gives back the comment and takes `onChange`, which returns queries of yours that are saved together with the change.

| Before | After |
|---|---|
| `{ id: 'ann', canModerate: true }` | `{ userId: 'ann', capabilities: ['comments.moderate'] }`, which `auth.require` gives you |
| `post(db, { target, body, author: { kind: 'user', userId } }, actor, sanitize, { scope })` | `post(db, actor, { target, body }, { sanitize, scope })` |
| `post(db, { target, body, author: { kind: 'guest', name, email, url } }, null, sanitize)` | `post(db, null, { target, body, guest: { name, email, url } }, { sanitize })` |
| a moderator posts with `author: { kind: 'user', userId: 'bob' }`, in the name of somebody else | `post(db, { userId: 'bob', capabilities: ['comments.moderate'] }, { target, body }, { sanitize })` |
| somebody who is signed in posts with `author: { kind: 'guest', … }` | `post(db, null, { target, body, guest }, { sanitize })` |
| `initialStatus: 'published'` | `status: 'published'` |
| `postModerated(db, input, actor, sanitize, moderator)` from `@openprim/comments/moderation` | `post(db, actor, input, { sanitize, moderator })` |
| `moderate(db, id, moderator, actor)` from `@openprim/comments/moderation` | `moderate(db, actor, id, moderator)` from `@openprim/comments` |
| `edit(db, id, body, actor, sanitize)` | `edit(db, actor, id, body, { sanitize })` |
| `setStatus(db, id, status, actor)`, `remove(db, id, actor)`, `removeTarget(db, target, actor)` | `setStatus(db, actor, id, status)`, `remove(db, actor, id)`, `removeTarget(db, actor, target)` |
| `list(db, target, query, actor)` | `list(db, actor, { target, ...query })`, with `null` for a visitor |
| `listForModeration(db, query, actor)` | `list(db, actor, query)` without `target` |
| `getById(db, id, actor)` | `getById(db, actor, id)` |
| `countCommentsByTargets(db, targets, actor, { scope })` | `countCommentsByTargets(db, actor, targets, { scope })` |
| `post`, `edit` and `setStatus` give `{ id, target }` (type `EntityRef`) | they give the comment |
| `CommentAuthzError` (`COMMENT_AUTHZ`) | `PermissionDeniedError`, `isPermissionDeniedError` from `@openprim/util/actor` (`PERMISSION_DENIED`) |
| `error.field` is `author.name`, `author.email` or `author.url` | `guest.name`, `guest.email`, `guest.url` |
| types `CommentModerator`, `CommentModerationControl` from `@openprim/comments/moderation` | from `@openprim/comments` |
| type `StoreOpts` | `CommentOptions` |

The errors have a `publicError` with the status to answer with. The table and what is in it stay as they are.
