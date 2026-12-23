---
"@openprim/billing": minor
---

Save a payment method and charge it later, with Stripe or PayPal. `stripeSaved` from `@openprim/billing/saved/stripe` and `paypalSaved` from `@openprim/billing/saved/paypal` have the same calls: `startSave` and `checkSave` for the buyer, `startCharge` and `charge` for you, and `removeMethod`. `settleSavedCharge` charges and books a payment in one call, and a repeated call takes the money once.

`claimIntent` of your own `IntentStore` can return the row of an open charge, `{ status: 'pending' | 'failed', amount, currency, providerRef }`, instead of `'pending'`. `dbIntents` does. `settleCharge` treats it like `'pending'`, and `settleSavedCharge` knows with it which charges you closed. Your `recordProviderRef` should keep a `providerRef` that is there already.
