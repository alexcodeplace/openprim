# @openprim/webhooks

Your users enter an address, and your app tells it what happens: an order was paid, a file is ready. This package signs each event, tries again when a server is down, and keeps a log that you can show. It works on Postgres and Cloudflare D1.

More on the package page: [openprim.net/packages/webhooks](https://openprim.net/packages/webhooks)

```sh
npm install @openprim/webhooks @openprim/util @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import { createWebhooks, pushSchema, webhooksSchema } from '@openprim/webhooks'
import { pglite } from '@openprim/db/pglite'
import { publicFetch } from '@openprim/util/public-address/node'

const db = pglite(webhooksSchema)
await pushSchema(db) // creates the two tables, once

const webhooks = createWebhooks({
  db,
  secret: process.env.WEBHOOK_SECRET ?? 'only-for-this-example-32-characters', // openssl rand -base64 32
  fetch: publicFetch,
  events: ['order.paid', 'order.refunded'],
  userAgent: 'Example-Webhooks',
  appWebhooks: true, // only for an app without customers or teams, see below
})

// A person adds an address. Show them the secret now, because nobody can read it later.
const admin = { userId: 'user-1', capabilities: ['webhooks.manage'] } // `auth.require` gives you this
const { webhook, secret } = await webhooks.add(admin, {
  name: 'Bookkeeping',
  url: 'https://example.com/webhooks',
  events: ['order.paid'],
})

// Something happens in your app.
await webhooks.queue([{ id: 'order-1-paid', type: 'order.paid', timestamp: new Date(), data: { order: 1, total: 4900 } }])

// Every minute, from a timer:
await webhooks.deliver()

const { deliveries } = await webhooks.deliveries(admin, webhook.id) // [{ event, state, attempts, status, answer, … }]
```

## Save an event together with the change

When your app stops between the change and `queue`, the event is lost. `queueWrites` gives you the queries instead, for your own transaction:

```ts
await db.transaction(async (tx) => {
  await tx.update(orders).set({ paid: true }).where(eq(orders.id, 1))
  for (const write of webhooks.queueWrites([event])) await tx.execute(write)
})
```

On D1, put them into the same batch: `db.batch([db.prepare(change), ...webhooks.queueWrites([event]).map((write) => db.prepare(write))])`.

Has your app customers or teams? Then leave out `appWebhooks`, and give each event the `tenantId` that it belongs to. Only their webhooks get it, and an event without a `tenantId` never goes to a webhook of a customer.

Give the same event the same `id` every time. Queueing it again changes nothing, so you can repeat a job without sending an event twice. An id has letters, digits, `_`, `:` and `-`.

## Sending

The package has no timer. Call `deliver` from a cron job, an alarm of a Durable Object, or `@openprim/jobs`:

- `deliver({ tries: 50, until })` stops at a number of requests or at a time, and `more` says whether something is left. `nextDue()` says when to call it next.
- Up to six webhooks are served side by side. Each gets one event at a time, the oldest first, and after a failure it rests until the next call. So a server that is down holds up nobody else.
- Two calls at the same time never send the same delivery.
- After a failure it waits 5, 15 and 45 minutes, then 2, 5, 8 and 8 hours. Then the delivery has failed.
- When a server accepts nothing for a day, or answers 410, the webhook is `stopped`. `onStopped(webhook)` hears it once, for an email to its owner.
- `forget(before)` deletes old deliveries. An event that is queued again after that is a new one.

## What the receiver gets

A `POST` with `{ id, type, timestamp, data }` as JSON, signed as [Standard Webhooks](https://www.standardwebhooks.com) says. There are libraries for most languages. In JavaScript:

```ts
import { Webhook } from 'standardwebhooks'

const event = new Webhook(secret).verify(await request.text(), Object.fromEntries(request.headers))
```

An event can arrive twice, when a server gets it and its answer is lost. The `id` is the same then. Events can also arrive in another order, and `timestamp` tells which was first.

## A page for your users

Every call takes the person who asks, and needs the right `webhooks.manage`:

**In an app with customers or teams, the actor needs their `tenantId`,** as `teams.actor(teamId, userId)` of `@openprim/tenancy` gives it. Without one, every call throws
`WebhookTenantError`, so a forgotten `tenantId` opens nothing. `createWebhooks({ …, appWebhooks: true })` is for webhooks that belong to no customer: there, an actor without
a `tenantId` manages those of the app itself, and never the ones of customers. An app that needs both makes two, and keeps the one with `appWebhooks` for its own staff.

| Call | What it does |
| --- | --- |
| `list(actor)` | All webhooks |
| `add(actor, { name, url, events })` | `{ webhook, secret }`. At most 20 webhooks for each customer, or `maxWebhooks` |
| `change(actor, id, { name, url, events })` | Changes one |
| `switch(actor, id, on)` | Switches it on or off. What waits when it is switched off has failed |
| `renewSecret(actor, id)` | A new secret. The old one ends at once |
| `remove(actor, id)` | Deletes it and its deliveries |
| `deliveries(actor, id, { before })` | 20 at a time, the newest first |
| `resend(actor, id, deliveryId)` | Sends a delivery now, and starts with its first try again |
| `test(actor, id)` | Sends an event `webhook.test` now |

`resend` and `test` return `{ ok, status, answer }`. A server that does not answer is no error: `status` is null, and `answer` is `not-public`, `timeout` or `unreachable`. Everything else has a `publicError` with a code and a status: `WEBHOOK_INVALID` (with `field`), `WEBHOOK_LIMIT`, `WEBHOOK_NOT_FOUND`, `WEBHOOK_BUSY` and `WEBHOOK_TENANT_MISSING`.

A webhook belongs to the `tenantId` of the actor who adds it, and every call sees only the webhooks of its actor's `tenantId`. Those of somebody else are not found.

## Safety

- **Addresses.** Only somebody with the right `webhooks.manage` can set an address, and only for webhooks of their own `tenantId`. It needs `https` and a public name, without a password or a port, and that is checked when it is saved and before every request. A public name can still lead to a private address. On Node, `publicFetch` looks at every address that the name leads to while it connects, and sends nothing when one of them is private. It uses no proxy. Redirects are never followed. On Cloudflare Workers, use the global `fetch`, which can't reach a private network, and switch on the compatibility flag [`global_fetch_strictly_public`](https://developers.cloudflare.com/workers/configuration/compatibility-flags/). It is required: without it, a request to a host in your own zone goes straight to your server, past the protection of Cloudflare.
- **Secrets.** The secret of a webhook is made from your `secret` and its id, and is not in the database. When you change your `secret`, every webhook has a new one, so tell the people who receive them.
- **Answers.** The log keeps the first 500 characters that a server said. It is text from a stranger, so show it as text and never as HTML.

## Databases and limits

The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`: a Postgres one, or `d1` for Cloudflare D1. `add` needs one with transactions on Postgres. For D1 migration files, `webhooksD1Sql()` gives the statements. With Drizzle Kit, export `webhooksEndpoints` and `webhooksDeliveries` from your schema file.

A request and its answer get 10 seconds together, or `timeoutMs`, which can be 60,000 at most.
