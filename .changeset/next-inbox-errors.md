---
"@openprim/notifications-react": minor
---

A failed request of the inbox throws an `HttpError`, as in all our clients, with `code`, `status`, `message` and `fields`.

| Before | After |
|---|---|
| `NotificationClientError` from `@openprim/notifications-react` | `HttpError` from `@openprim/util/calls/browser`, or an error of your own in a client of your own |
| `isNotificationClientError(error)` from `@openprim/notifications-react` | `isHttpError(error)` from `@openprim/util/calls/browser` |
