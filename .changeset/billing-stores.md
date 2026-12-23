---
"@openprim/billing": minor
---

The two stores that `settleCharge` and `ingestWebhook` need are in the package now, for Postgres with Drizzle. You don't have to write them from the SQL in our comments:

```ts
import { dbIntents, dbWebhookEvents, pushSchema, reconcileOpenCharges } from '@openprim/billing/store-db'
```

`dbIntents(db)` saves each charge before the provider hears of it, so a crash neither loses a payment nor takes it twice. `dbWebhookEvents(db)` keeps a webhook event from running twice. `pushSchema(db)` creates their tables, `charge_intents` and `webhook_events`. `reconcileOpenCharges` is for your timer: it asks the provider about charges that stayed open, books the ones that were paid and closes the ones that failed. It saves the amount that was paid and the provider's ID for the payment.

- Stores of your own work as before. If your tables have the names and columns from our comments, you can switch and keep the data. `pushSchema` adds the columns `provider_ref` and `checked_at` to `charge_intents` if they are missing. It throws and changes nothing in a table that has the same name and doesn't fit.
- A status of your own in `charge_intents` counts as open, so it never leads to a second charge. Only `settled` means paid, and only `settled` and `failed` are closed.
- With more than one webhook address, give each store a name: `dbWebhookEvents(db, { name: 'shop' })`. Without one, the events you saved so far stay known.
- `dbIntents` tells `settleCharge` what was paid under a charge key, so a request for another amount or currency throws `ChargeConflictError`.
