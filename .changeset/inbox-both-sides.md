---
"@openprim/notifications": minor
"@openprim/notifications-react": minor
---

The inbox comes with its route and its client:

- `handleInbox(request, { db, origin, actor })` from `@openprim/notifications/http` answers for the list, the number of unread ones and "mark as read". `actor` says who is signed in, and a change from another website is refused.
- `httpInbox('/api/inbox')` from `@openprim/notifications-react` is the `client` for the bell and the list.

`nextCursor` of a `NotificationClient` may now be `null` after the last page, as the server sends it. A client of your own works as before.

`list` of the store takes only whole numbers in a cursor and throws `InvalidCursorError` for anything else.

A failed request throws an `HttpError`, as in all our clients, with `code`, `status`, `message` and `fields`:

| Before | After |
|---|---|
| `NotificationClientError` from `@openprim/notifications-react` | `HttpError` from `@openprim/util/calls/browser`, or an error of your own in a client of your own |
| `isNotificationClientError(error)` from `@openprim/notifications-react` | `isHttpError(error)` from `@openprim/util/calls/browser` |
