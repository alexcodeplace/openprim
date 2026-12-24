---
"@openprim/webhooks": minor
---

New package: your app tells other people's servers what happens.

```ts
const webhooks = createWebhooks({ db, secret, fetch: publicFetch, events: ['order.paid'], userAgent: 'Example-Webhooks', appWebhooks: true })

const { webhook, secret } = await webhooks.add(actor, { name: 'Bookkeeping', url: 'https://example.com/webhooks', events: ['order.paid'] })
await webhooks.queue([{ id: 'order-1-paid', type: 'order.paid', timestamp: new Date(), data: { order: 1 } }])
await webhooks.deliver() // from a cron job, an alarm or @openprim/jobs
```

- Events are signed as Standard Webhooks says, so receivers can use a library that exists.
- `queueWrites` saves an event in the same transaction or batch as your change.
- A failed delivery is tried eight times within a day. A server that accepts nothing for a day is switched off, and your app hears about it.
- With a `tenantId`, each customer has webhooks of their own, and gets only their own events. An actor without one is refused, unless you say `appWebhooks: true` for webhooks that belong to the app itself.
- An address in your own network is refused, and a redirect is never followed. On Cloudflare Workers, that needs the compatibility flag `global_fetch_strictly_public`.
- It works on Postgres and Cloudflare D1.
