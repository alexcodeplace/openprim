# Events for other people's servers

`@openprim/webhooks` sends events of an app to addresses that its users choose, signs them, tries again when that fails, and shows what happened. It works on Postgres and Cloudflare D1.

## Why

Sending one request is easy. The rest is what every app builds again: an event must not get lost between the change and the request, a server that is down must not lose events or stop the others, a receiver has to know who sent it, and nobody may use the feature to reach the app's own network.

## Set up

```ts
const webhooks = createWebhooks({
  db,
  secret: env.WEBHOOK_SECRET,
  fetch: publicFetch,
  events: ['order.paid', 'order.refunded'],
  userAgent: 'Example-Webhooks',
})
```

- Creating it reads nothing and starts nothing, so one per request is fine.
- `secret` has at least 32 characters. The secrets of the webhooks are derived from it, so a copy of the database holds none of them.
- `fetch` is required, because it decides what can be reached. On Node, pass `publicFetch` of `@openprim/util/public-address/node`. On Workers, the global `fetch` can't reach a private network, and the compatibility flag `global_fetch_strictly_public` is required: without it, a request to a host in the zone of the Worker goes straight to the origin, past the protection of Cloudflare.
- `events` are the names a webhook can choose.
- `maxWebhooks` (20, for each customer), `timeoutMs` (10,000, at most 60,000, for a request and its answer together), `now` and `onStopped(webhook)` are optional.
- `appWebhooks: true` is for webhooks that belong to no customer. An app without customers sets it. An app with customers leaves it out, or makes a second `createWebhooks` with it for its own staff.
- Options that can't work throw a `TypeError`. So does an event with an unknown type, a wrong id or no valid time, because that is a mistake in the app.

## Tables

| `webhooks_endpoints` | |
| --- | --- |
| `id` | `uuid`, or `text` on D1. Primary key |
| `tenant_id` | `text`. The customer or team that it belongs to, null for the app itself |
| `name`, `url` | `text` |
| `events` | JSON list of names |
| `state` | `on`, `off` or `stopped` |
| `since` | It gets nothing that happened before |
| `secret_version` | `integer`, 1 |
| `failing_since` | Null while its server accepts events |
| `created_at` | |

| `webhooks_deliveries` | |
| --- | --- |
| `id` | Growing number. Primary key |
| `endpoint_id` | to `webhooks_endpoints`, cascade |
| `event_id`, `event`, `body` | `text` |
| `state` | `waiting`, `sending`, `delivered` or `failed` |
| `attempts` | `integer`, 0 |
| `created_at`, `next_at`, `tried_at` | |
| `status`, `answer` | What the server said last. `answer` has at most 500 characters |

Unique: endpoint and event id, and endpoint where the state is `sending`. Index: state and `next_at`, and tenant and `created_at` of the webhooks. Times are `timestamptz`, or ISO 8601 text on D1.

## Events

An event is `{ id, type, timestamp, data, tenantId? }`. It goes only to webhooks with exactly the same `tenantId`, and without one only to those that have none. The same event always has the same id: 1 to 200 letters, digits, `_`, `:` and `-`. A full stop separates the parts of the signed text, so an id has none.

| Call | Result |
| --- | --- |
| `queueWrites(events)` | Queries for the app's own transaction or batch, so that a change and its event are saved together or not at all |
| `queue(events)` | Runs them |
| `deliver({ tries?, until? })` | Sends what is due. `{ tried, more }` |
| `nextDue()` | When the next try is due, or null. For an alarm or a job |
| `forget(before)` | Deletes deliveries created before a date |

- The package has no clock and no worker. The app calls `deliver` from a cron job, an alarm or `@openprim/jobs`.
- Queueing is one query: it copies the event for every webhook of the same `tenantId` that is on, wants this type and was switched on before. A webhook that is removed in the same moment is left out, and never breaks the transaction of the app. Queueing an event again changes nothing.
- `deliver` serves up to six webhooks side by side, as many requests as a Worker can have open, and each one gets one event at a time, the oldest first. After a failure a webhook rests until the next call.
- Two calls at once never send the same delivery. One that was cut off is tried again after two minutes, so a receiver can get an event twice, and recognises it by its id.
- Pauses after a failure: 5, 15 and 45 minutes, 2, 5, 8 and 8 hours. Then the delivery has failed.
- When something breaks for one webhook, such as `onStopped`, `deliver` goes on with the others and throws the error at its end.
- `nextDue` can be in the past. It leaves out what can't start yet because the webhook has another delivery on its way, and gives the end of that one's two minutes.

## The request

`POST` with `{ id, type, timestamp, data }` as JSON, and the headers of [Standard Webhooks](https://www.standardwebhooks.com): `webhook-id`, `webhook-timestamp` and `webhook-signature: v1,…`. The body stays the same for every try, and time and signature are new.

- Any 2xx status is success. A redirect is a failure and is never followed.
- 410 switches the webhook off at once. So does the first failure when its server has accepted nothing for a day. The state is `stopped`, `onStopped` is called once, and what was waiting has failed.
- The address is checked with `publicUrl` when it is saved and again before every request.
- Of the answer, 2 KB are read. Control characters are removed.

## Management

Every call takes an actor and needs the right `webhooks.manage`. A webhook belongs to `actor.tenantId`. Every call sees only the webhooks with the same `tenantId`, and one of somebody else is not found. An actor without a `tenantId` is refused with `WebhookTenantError`. With `appWebhooks: true` such an actor manages the webhooks of the app itself, and never those of customers. An empty `tenantId` is always refused.

| Call | Result |
| --- | --- |
| `list(actor)` | Their webhooks, the oldest first. Never a secret |
| `add(actor, { name, url, events })` | `{ webhook, secret }`. The secret (`whsec_…`) is shown this once |
| `change(actor, id, { name, url, events })` | The webhook |
| `switch(actor, id, on)` | The webhook. What waits when it is switched off has failed |
| `renewSecret(actor, id)` | `{ webhook, secret }`. The old one ends at once |
| `remove(actor, id)` | Deletes it and its deliveries |
| `deliveries(actor, id, { before? })` | `{ deliveries, hasMore }`, 20 at a time, the newest first |
| `resend(actor, id, deliveryId)` | Sends it now, whatever happened before, and starts with its first try |
| `test(actor, id)` | Sends an event `webhook.test` now |

## Errors

| Error | `publicError` |
| --- | --- |
| `WebhookInputError`, with `field` | `WEBHOOK_INVALID`, 422 |
| `WebhookLimitError` | `WEBHOOK_LIMIT`, 409 |
| `WebhookNotFoundError` | `WEBHOOK_NOT_FOUND`, 404 |
| `WebhookBusyError`: another delivery is on its way | `WEBHOOK_BUSY`, 409 |
| `WebhookTenantError`: the actor has no `tenantId` | `WEBHOOK_TENANT_MISSING`, 403 |

A server that doesn't answer is not an error. `resend` and `test` return `{ ok, status, answer }`, and the log has the same. Without an answer, `status` is null and `answer` is `not-public`, `timeout` or `unreachable`. After a redirect, `answer` is empty.

`resend` and `test` also work for a webhook that is off or stopped. Then there is one try.

## Not included

- Receiving webhooks. A receiver uses a Standard Webhooks library.
- Finding out what changed in the app, and naming it.
- Order between events. A retry can arrive after a later event, and `timestamp` tells.
