---
"@openprim/commerce-checkout": minor
---

`createFakeIntentStore` from `@openprim/commerce-checkout/testing` answers a paid charge with what was paid, as every intent store does now.

| Before | After |
| --- | --- |
| `store.setClaimResult(chargeKey, 'settled')` | `store.intents.set(chargeKey, { status: 'settled', amount: 5000n, currency: 'EUR' })` |
| `store.setClaimResult(chargeKey, 'pending')` | `store.intents.set(chargeKey, { status: 'pending', amount: 5000n, currency: 'EUR' })` |
| `store.setClaimResult(chargeKey, 'won')` | nothing: a charge that isn't in `store.intents` is won |
