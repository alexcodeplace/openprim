---
"@openprim/commerce-cart": minor
"@openprim/commerce-catalog": patch
"@openprim/commerce-inventory": minor
"@openprim/commerce-marketplace": minor
"@openprim/affiliate": patch
---

Carts keep every change, and small fixes for lists, stock and seller terms.

- **Cart:** two changes at the same time both count, and a buyer who signs in on two devices at once has one cart.- **Cart:** `merge` takes over products that the buyer didn't have in their cart. It failed with a duplicate key. When buyers sign in again with their own cart, it stays as it is, and a cart that belongs to another user stays with them. Forget the cart ID in the browser when a buyer signs out.
- **Catalog:** `listProducts` returns products in the order they were made. Before, one could be on two pages and another on none.
- **Inventory:** `setInventory` without `vendorId` keeps the vendor of the item. **Pass `vendorId: null` if you want to remove it.**
- **Marketplace:** `setVendorCommissionRate` throws `VendorTermsError` for a seller with settlement terms. **Change their rate with `configureSellerTerms`.** If a seller's profile fails with `SELLER_INTEGRITY` because their rate was changed alone, set it back to the rate in the terms.
- **Affiliate:** `getProgramConversion` and `listProgramConversions` give buyers and partners no `signalCodes`, and `FRAUD_HOLD` for everything that a fraud check holds. Administrators see all of it.
