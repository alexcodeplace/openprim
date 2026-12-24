# @openprim/notifications-react

A notification bell and a list for React. They read the inbox of `@openprim/notifications` through one route on your server.

More on the package page: [openprim.net/packages/notifications-react](https://openprim.net/packages/notifications-react)

```sh
npm install @openprim/notifications-react react react-dom
```

```tsx
import { useState } from 'react'
import { httpInbox, NotificationBell, NotificationList } from '@openprim/notifications-react'

const inbox = httpInbox('/api/inbox')

export function Notifications() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <NotificationBell client={inbox} onOpen={() => setOpen(!open)} />
      {open && <NotificationList client={inbox} emptyState={<p>Nothing new.</p>} />}
    </>
  )
}
```

For your own design, `useNotifications(client, { pollMs })` gives you the same data, and `error` when a request failed. From `httpInbox` that is an `HttpError` of `@openprim/util/calls/browser`, with `code`, `status` and a `message` for the person. The bell and the list follow each other when you give both the same `client`. [`@openprim/notifications`](https://www.npmjs.com/package/@openprim/notifications) runs the inbox, and its `handleInbox` is the route behind `/api/inbox`. For routes of your own, write a `NotificationClient` instead of `httpInbox`, and read the user from the session there.

[Build a notification system: bell, unread count and email](https://openprim.net/guides/notification-system-postgres-react) has the server side, too.
