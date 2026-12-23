# @openprim/notifications

Reach people by email, web push or in-app inbox, whichever they've chosen.

More on the package page: [openprim.net/packages/notifications](https://openprim.net/packages/notifications)

```sh
npm install @openprim/notifications @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import { notify, type DedupStore, type PreferenceStore } from '@openprim/notifications'
import {
  createDbNotificationStore, createInboxChannel, notificationsSchema, notificationsTableSql,
} from '@openprim/notifications/inbox'
import { createPgliteClient } from '@openprim/db/postgres/pglite'

const db = createPgliteClient({ schema: notificationsSchema })
await db.$client.exec(notificationsTableSql())

// Keep both of these in your database. This is the smallest version that works.
const sent = new Set<string>()
const dedup: DedupStore = { seen: async (key) => sent.has(key), mark: async (key) => void sent.add(key) }
const preferences: PreferenceStore = { getEnabledChannels: async () => ['inbox', 'email'] }

const inbox = createDbNotificationStore(db)
const results = await notify(
  {
    id: 'order-7-shipped',
    type: 'order.shipped',
    userId: 'user-1',
    template: { subject: 'Order {{number}} is on its way', body: 'Follow it in your account.' },
    data: { number: '7' },
    recipients: { inbox: { userId: 'user-1' } },
  },
  { adapters: [createInboxChannel(inbox)], preferences, dedup },
)

const unread = await inbox.unreadCount('user-1') // 1
```

Only `@openprim/notifications/inbox` needs a database: `npm install drizzle-orm`. `notify`, `/email` and `/webpush` work without it.

The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`. Add email with `createEmailChannel` from `/email`, and web push with `createWebPushChannel` from `/webpush`.

`notify` gives you one result per channel, so you can see what failed. Call it from a background job to keep your requests fast, and give every event an `id` so repeats are skipped.
