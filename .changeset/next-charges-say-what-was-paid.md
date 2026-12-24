---
"@openprim/billing": minor
---

`settleCharge` and `settleSavedCharge` always compare a repeated charge with what was paid under its `chargeKey`. So an intent store has one way to say that a charge is settled: with its row. `dbIntents` does that, and nothing changes for you if you use it.

| Before | After |
| --- | --- |
| `claimIntent` of an `IntentStore` of your own can return `'settled'` for a paid charge | it returns `{ status: 'settled', amount: 5000n, currency: 'EUR', providerRef: 'pi_1' }` from the row. `providerRef` can be null. `'settled'` alone is a `TypeError`, and nothing is charged |
| `settleSavedCharge` returns `{ kind: 'settled' }` for a charge that such a store calls settled | the same for the same amount and currency. For another one it throws `SavedConflictError` |

What your table has stays as it is. An older store has the amount and the currency in it already, because `claimIntent` gets both.
