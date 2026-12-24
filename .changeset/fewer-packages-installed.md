---
"@openprim/affiliate-react": minor
"@openprim/commerce-checkout": minor
"@openprim/commerce-checkout-react": minor
"@openprim/commerce-marketplace-react": minor
"@openprim/commerce-orders": minor
"@openprim/content": minor
"@openprim/inventory": minor
"@openprim/notifications": minor
---

These packages no longer depend on other OpenPrim packages that they only took a type from, or didn't use at all:

| Package | No longer depends on |
|---|---|
| `affiliate-react` | `affiliate`, `commerce-marketplace`, `ledger`, and with them the catalog, orders and stock packages |
| `commerce-checkout` | `commerce-cart` |
| `commerce-checkout-react` | `commerce-orders-react` |
| `commerce-marketplace-react` | `ledger` |
| `commerce-orders` | `tax` |
| `content` | `search` |
| `inventory` | `ledger` |
| `notifications` | `mail` |

`commerce-marketplace-react` still brings `ledger` along, through `commerce-marketplace`. The others no longer install what is in their row.

If your app imports one of them, install it yourself, for example `npm install @openprim/mail`. They work together as before. The types have the same shape, and you can import them from the package that uses them: `AccountBalance` and the others from `affiliate-react`, `VendorBalance` from `commerce-marketplace-react/settlement`, `OrderTaxRate` from `commerce-orders/finance`, `ContentSearch` from `content`, and `EmailMessage` from `notifications/email`.
