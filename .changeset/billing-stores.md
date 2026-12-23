---
"@openprim/billing": minor
---

The two stores that `settleCharge` and `ingestWebhook` need are in the package now, for Postgres with Drizzle. You don't have to write them from the SQL in our comments:

```ts
import { dbIntents, dbWebhookEvents, pushSchema } from '@openprim/billing/store-db'
```

`dbIntents(db)` saves each charge before the provider hears of it, so a crash neither loses a payment nor takes it twice. `dbWebhookEvents(db)` keeps a webhook event from running twice. `pushSchema(db)` creates their tables, `charge_intents` and `webhook_events`.

- Stores of your own work as before. If your tables have the names and columns from our comments, you can switch and keep the data. `charge_intents` needs a `provider_ref` column.
- `dbIntents` refuses a charge key that was used with another amount or currency, instead of reporting the new amount as paid.
