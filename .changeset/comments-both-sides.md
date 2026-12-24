---
"@openprim/comments": minor
---

Comments come with their route and a client for the browser:

- `handleComments(request, { db, origin, actor, sanitize, mayRead, visitorLimit })` from `@openprim/comments/http` answers visitors and moderators. `mayRead` says who may see a record, and so who may list and post comments on it.
- `httpComments('/api/comments')` from `@openprim/comments/browser` lists, posts, edits, reviews and removes them. It needs no React.
