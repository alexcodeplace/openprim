---
"@openprim/notifications-react": minor
---

`loadMore` of `useNotifications` throws when it fails, like `markRead`, and `error` says why. `loadingMore` is true while it runs. Nobody has to catch what is in `error` already: `onClick={() => markRead([id])}` is enough.

| Before | After |
|---|---|
| `await loadMore()` ends well when it fails, and `error` is set | it throws, and `error` is set |
| `list` of your own `NotificationClient` may leave out `nextCursor` at the end | `nextCursor: null`. `httpInbox` does that already |
