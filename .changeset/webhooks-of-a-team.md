---
"@openprim/webhooks": minor
---

In an app with customers or teams, give the actor their `tenantId`, as `teams.actor(teamId, userId)` of `@openprim/tenancy` does. Every call that manages webhooks needs it now, and throws `WebhookTenantError` (403, `WEBHOOK_TENANT_MISSING`) without it.

**Does your app have no customers or teams, or webhooks of its own?** Add `appWebhooks: true` to `createWebhooks`:

```ts
const webhooks = createWebhooks({ db, secret, fetch: publicFetch, events: ['order.paid'], userAgent: 'Example-Webhooks', appWebhooks: true })
```

An app that needs both makes two, and keeps this one for its own staff.

`createWebhooks` also takes the database client of your app without a cast, when it knows other tables. No migration.
