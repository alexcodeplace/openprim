---
"@openprim/commerce-marketplace-react": minor
---

`@openprim/commerce-marketplace-react` no longer depends on `@openprim/commerce-catalog` and `@openprim/commerce-orders` itself, because it only took types from them. The types have the same shape, and `CreateVendorProductWire` is still exported. Both packages still come along through `commerce-marketplace`, `commerce-catalog-react` and `commerce-orders-react`.

If your app imports one of them, install it yourself, for example `npm install @openprim/commerce-orders`.
