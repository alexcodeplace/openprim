---
"@openprim/commerce-checkout": minor
"@openprim/commerce-fulfillment": minor
"@openprim/tax": minor
---

Paths that only repeated the main one are gone, and so is a tax rule that knew one country.

| Before | After |
|---|---|
| `@openprim/commerce-checkout/reconcile` | `@openprim/commerce-checkout` |
| `@openprim/commerce-fulfillment/digital`, `/voucher`, `/physical` | `@openprim/commerce-fulfillment` |
| `resolveTaxability({ supplier, customer, supplyType })` from `@openprim/tax/taxability` | gone. It knew only that a seller in Israel charges no VAT to buyers abroad. `@openprim/tax/calculator` works out the tax for an address, with the rates of Stripe or your own |
