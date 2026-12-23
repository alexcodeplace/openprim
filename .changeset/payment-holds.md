---
"@openprim/billing": minor
---

Reserve money now and take it later, with Stripe or PayPal. `stripeHolds` from `@openprim/billing/holds/stripe` and `paypalHolds` from `@openprim/billing/holds/paypal` have the same calls: `startHold`, `checkHold`, `captureHold` for all of it or a part, and `releaseHold`. A PayPal hold that is older than three days is renewed when you take the money.
