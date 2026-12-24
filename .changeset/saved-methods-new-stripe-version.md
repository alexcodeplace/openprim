---
"@openprim/billing": patch
---

`stripeSaved` charges saved payment methods also when you set `apiVersion`, or your own Stripe client, to version `2026-09-30.endive` or later. Stripe refused such a charge with `payment_method_types_no_longer_supported`, and took nothing. With the version that this package uses by itself, nothing changes.
