---
"@openprim/commerce-cart": minor
"@openprim/commerce-catalog": patch
"@openprim/commerce-checkout": minor
"@openprim/commerce-inventory": minor
"@openprim/commerce-promotions": minor
"@openprim/commerce-marketplace": minor
"@openprim/affiliate": patch
---

Carts keep every change, and small fixes for lists, stock, promotions and seller terms.

- **Cart:** two changes at the same time both count, and a buyer who signs in on two devices at once has one cart. If you have your own `CartStore`, add `update` for that. Without it your store works as before.
- **Cart:** `merge` of `createDbCartStore` takes over products that the buyer didn't have in their cart. It failed with a duplicate key. When buyers sign in again with their own cart, it stays as it is, and a cart that belongs to another user stays with them. Forget the cart ID in the browser when a buyer signs out.
- **Catalog:** `listProducts` returns products in the order they were made. Before, one could be on two pages and another on none.
- **Checkout:** `cart` is required in `CheckoutInput`. `cartId` was never read, and is deprecated. Load the cart on your server and pass it.
- **Inventory:** `setInventory` without `vendorId` keeps the vendor of the item. **Pass `vendorId: null` if you want to remove it.**
- **Promotions:** `getPromoByCode` returns `uses` for a promotion with `maxUses`, and `validatePromo` rejects one that is used up, also when you don't pass `globalUses`. For `perUserCap` you still need `userRedemptionCount`.
- **Marketplace:** `setVendorCommissionRate` throws `VendorTermsError` for a seller with settlement terms. **Change their rate with `configureSellerTerms`.** If a seller's profile fails with `SELLER_INTEGRITY` because their rate was changed alone, set it back to the rate in the terms.
- **Affiliate:** `getProgramConversion` and `listProgramConversions` give buyers and partners no `signalCodes`, and `FRAUD_HOLD` for everything that a fraud check holds. Administrators see all of it.
