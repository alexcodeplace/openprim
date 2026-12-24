---
"@openprim/notifications-react": minor
---

`loadMore` of `useNotifications` throws when it fails, like `markRead`, and `error` says why. `loadingMore` is true while it runs. An error shows up once: in `error` when your screen uses it, and nobody has to catch it then. Otherwise the call throws it to your `Button` or `Form`, and to the browser when nobody waits.

| Before | After |
|---|---|
| `await loadMore()` ends well when it fails, and `error` is set | it throws, and `error` is set |
| `useNotifications({ list, unreadCount, markRead })` with a client that is made in the component | make it once, outside the component |
| `list` of your own `NotificationClient` may leave out `nextCursor` at the end | `nextCursor: null`. `httpInbox` does that already |
