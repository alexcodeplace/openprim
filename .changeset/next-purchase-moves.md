---
"@openprim/affiliate": minor
"@openprim/affiliate-react": minor
"@openprim/commerce-checkout": minor
"@openprim/commerce-checkout-react": minor
"@openprim/commerce-fulfillment": minor
"@openprim/commerce-inventory": minor
"@openprim/commerce-marketplace": minor
"@openprim/commerce-marketplace-react": minor
---

Purchases from several sellers, and the partner programs that belong to them, move to the marketplace packages. `@openprim/commerce-checkout` is for a shop with one seller, and needs four packages less.

| Before | After |
|---|---|
| `@openprim/commerce-checkout/purchase` | `@openprim/commerce-marketplace/purchase` |
| `@openprim/commerce-checkout/paypal/purchase` | `@openprim/commerce-marketplace/paypal` |
| `@openprim/commerce-checkout-react/purchase` | `@openprim/commerce-marketplace-react/purchase` |
| `@openprim/commerce-inventory/commitments` | `@openprim/commerce-marketplace/commitments` |
| `@openprim/commerce-fulfillment/manual` | `@openprim/commerce-marketplace/manual` |
| `@openprim/affiliate/programs` | `@openprim/commerce-marketplace/programs` |
| `@openprim/affiliate/conversions` | `@openprim/commerce-marketplace/conversions` |
| `@openprim/affiliate/welcome` | `@openprim/commerce-marketplace/welcome` |

- **The calls, the tables and what is saved stay the same.**
- **`@openprim/affiliate` stays the package for partners of a shop:** commissions, balances, fraud checks and payouts. `@openprim/affiliate-react` shows the programs, so it takes its types from the marketplace package now.
- **Do you run the fraud checks yourself for a program?** `ProgramEarnCtx` needs `evidence()` and `countBuyersWithIp(ipHash, windowHours)`. `@openprim/commerce-marketplace` passes both.
- **New:** `@openprim/affiliate` exports `evaluateReferralSignup`, and `@openprim/commerce-inventory/holds` has the steps that `consume` and `release` are made of, for packages that need rules of their own. `@openprim/commerce-fulfillment` exports `fulfillmentLineStepId`.
- **Is your shop the only seller?** Then `startCheckout`, `paypalCheckout` or `stripeCheckout` from `@openprim/commerce-checkout` do the job without vendors, partners and their settings.
