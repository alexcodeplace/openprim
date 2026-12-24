---
"@openprim/commerce-checkout": minor
"@openprim/commerce-checkout-react": minor
"@openprim/commerce-marketplace": minor
"@openprim/commerce-marketplace-react": minor
---

Purchases from several sellers move to the marketplace packages. `@openprim/commerce-checkout` is for a shop with one seller, and needs four packages less.

| Before | After |
|---|---|
| `@openprim/commerce-checkout/purchase` | `@openprim/commerce-marketplace/purchase` |
| `@openprim/commerce-checkout/paypal/purchase` | `@openprim/commerce-marketplace/paypal` |
| `@openprim/commerce-checkout-react/purchase` | `@openprim/commerce-marketplace-react/purchase` |

- **The calls, the tables and what is saved stay the same.**
- **Is your shop the only seller?** Then `startCheckout`, `paypalCheckout` or `stripeCheckout` from `@openprim/commerce-checkout` do the job without vendors, partners and their settings.
