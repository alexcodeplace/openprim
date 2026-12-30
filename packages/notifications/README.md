# @openprim/notifications

One call reaches people by email, web push, Telegram or an inbox in your app, whichever they've chosen. The inbox lives in your own database, and `@openprim/notifications-react` has the bell and the list.

More on the package page: [openprim.net/packages/notifications](https://openprim.net/packages/notifications)

```sh
npm install @openprim/notifications @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import { notify, type DedupStore, type PreferenceStore } from '@openprim/notifications'
import {
  dbInbox, notificationsSchema, pushSchema,
} from '@openprim/notifications/inbox'
import { pglite } from '@openprim/db/pglite'

const db = pglite(notificationsSchema)
await pushSchema(db) // creates the table, once

// Keep both of these in your database. This is the smallest version that works in one process.
const sent = new Set<string>()
const sending = new Set<string>()
const dedup: DedupStore = {
  seen: async (key) => sent.has(key),
  mark: async (key) => void sent.add(key),
  claim: async (key) => !sent.has(key) && !sending.has(key) && Boolean(sending.add(key)),
  release: async (key) => void sending.delete(key),
}
const preferences: PreferenceStore = { getEnabledChannels: async () => ['inbox', 'email'] }

const inbox = dbInbox(db)
const results = await notify(
  {
    id: 'order-7-shipped',
    type: 'order.shipped',
    userId: 'user-1',
    template: { subject: 'Order {{number}} is on its way', body: 'Follow it in your account.' },
    data: { number: '7' },
    recipients: { inbox: { userId: 'user-1' } },
  },
  { adapters: [inbox], preferences, dedup },
)

const unread = await inbox.unreadCount('user-1') // 1
```

Only `/inbox` and `/http` need a database: `npm install drizzle-orm`. `notify`, `/email`, `/webpush` and `/telegram` work without it.

The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`: a Postgres one, or `d1` for Cloudflare D1. For D1 migration files, `notificationsD1Sql()` gives the statements. Add email with `emailChannel` from `/email`, web push with `webPushChannel` from `/webpush`, and Telegram with `telegramChannel` from `/telegram`.

`notify` gives you one result per channel, so you can see what failed. Call it from a background job to keep your requests fast, and give every event an `id` so repeats are skipped.

## The inbox in the browser

One route is the whole server side, in Astro, Hono, Next or a Worker:

```ts
import { handleInbox } from '@openprim/notifications/http'

export const ALL = ({ request }: { request: Request }) =>
  handleInbox(request, {
    db,
    origin: 'https://app.example.com',
    actor: async (answer) => await readSession(request, answer), // your sign-in: { userId }, or null
  })
```

In the browser, `httpInbox('/api/inbox')` from [`@openprim/notifications-react`](https://www.npmjs.com/package/@openprim/notifications-react) speaks to it, and the bell and the list take that as their `client`.

- `actor` says who is asking. Take that from your session, never from the request. What you set on `answer`, such as the cookie of a renewed session, reaches the browser.
- Marking as read is refused when it comes from another website. A request without an `Origin` header is refused too, so an app that isn't a browser sends that header itself.
- Errors look like all of ours: `{ error: { code, message, fields } }`. `texts` has your words for them, and `report` gets what broke inside.

[Build a notification system: bell, unread count and email](https://openprim.net/guides/notification-system-postgres-react) has the table, the route, the bell and the email.

## Telegram

Write `/newbot` to [@BotFather](https://t.me/BotFather), and it gives you the token of your bot.

```ts
import { telegramChannel } from '@openprim/notifications/telegram'

const telegram = telegramChannel({ botToken: env.TELEGRAM_BOT_TOKEN })
// in the event, a person:  recipients: { telegram: { chatId: 123456789 } }
// or a group:              recipients: { telegram: { chatId: -987654321 } }
```

- A bot can't write first. A person sends it any message, or you add it to a group, and `https://api.telegram.org/bot<token>/getUpdates` then shows the `chat.id`. That of a group is below zero. `topicId` picks a topic of the group.
- The message is plain text: the subject, and the body on the next line. `text` makes it your own. Over 4,096 characters it is cut, and ends with "…".
- A failure has a `code`: `invalid_recipient` when the chat is gone or somebody blocked the bot, `invalid_credentials` for the token, and `rate_limited`, with `retryAfterMs` for how long Telegram wants you to wait.

## Send an event once

Before it sends, `notify` reserves the event with `claim`. A second call with the same event gets `status: 'failed'` with the error code `in_progress` until the first one is done, because the first one can still fail. Let your job try again, and it gets `deduped`. A process that dies while it sends keeps the event for 5 minutes. After that, another call can send it. The same goes for a send that takes longer, so keep the waits in `retry` shorter than that.

In Postgres, the store is one table:

```ts
import type { DedupStore } from '@openprim/notifications'
import { and, eq, lt } from 'drizzle-orm'
import { boolean, pgTable, text, timestamp } from 'drizzle-orm/pg-core'

export const sends = pgTable('notification_sends', {
  key: text('key').primaryKey(),
  sent: boolean('sent').notNull().default(false),
  claimedUntil: timestamp('claimed_until', { withTimezone: true }).notNull(),
})

const dedup: DedupStore = {
  async seen(key) {
    return (await db.select().from(sends).where(and(eq(sends.key, key), eq(sends.sent, true)))).length > 0
  },
  async claim(key, seconds) {
    const claimedUntil = new Date(Date.now() + seconds * 1000)
    const claimed = await db.insert(sends).values({ key, claimedUntil }).onConflictDoUpdate({
      target: sends.key,
      set: { claimedUntil },
      setWhere: and(eq(sends.sent, false), lt(sends.claimedUntil, new Date())),
    }).returning()
    return claimed.length > 0
  },
  async mark(key) {
    await db.insert(sends).values({ key, sent: true, claimedUntil: new Date() })
      .onConflictDoUpdate({ target: sends.key, set: { sent: true } })
  },
  async release(key) {
    await db.delete(sends).where(and(eq(sends.key, key), eq(sends.sent, false)))
  },
}
```

Delete old rows once an event can no longer be repeated. A store with `seen` and `mark` alone still works, but two equal events at the same moment can then both go out. A provider that times out after it has sent an email looks like a failure, so the next try sends a second one.
