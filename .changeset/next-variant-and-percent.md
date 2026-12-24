---
"@openprim/commerce-inventory": minor
"@openprim/commerce-marketplace": minor
"@openprim/commerce-promotions": minor
---

Stock says `variantId` like the catalog, the cart and the orders, and a promotion has a `percent`. Nothing changes in your tables: the columns `sku_id` and `value_bps` stay, with everything in them, and there is nothing to migrate.

| Before | After |
| --- | --- |
| `setInventory(tx, { skuId, quantityTotal, vendorId })` | `setInventory(tx, { variantId, quantityTotal, vendorId })` |
| `setOwnedInventory(tx, { skuId, vendorId, quantityTotal })` | `setOwnedInventory(tx, { variantId, vendorId, quantityTotal })` |
| `reserve(tx, { skuId, qty, holderRef, now, ttlMs })` | `reserve(tx, { variantId, qty, holderRef, now, ttlMs })` |
| `putBack(tx, { key, skuId, qty, reservationId })` or with `soldOn` | `putBack(tx, { key, variantId, qty, reservationId })` |
| `error.skuId` of `OversoldError`, `InventoryItemNotFoundError` and `ReturnExceedsSoldError` | `error.variantId` |
| `error.field === 'skuId'` of `InventoryValidationError` and `StockReservationError` | `error.field === 'variantId'` |
| `inventoryItem.skuId`, `stockReservation.skuId` and `stockReturn.skuId` in your own Drizzle queries | `.variantId` |
| `skuId` in the types `InventoryItem`, `ReserveArgs`, `OwnedInventoryInput` and `StockReservation`, which `lockReservation` and `getStockReservation` return | `variantId` |
| `readCommitment` of your `StockCommitmentReader` returns `{ reservationId, holderRef, skuId, qty, state }` | `{ reservationId, holderRef, variantId, qty, state }` |
| `definition: { kind: 'percentage', valueBps: 1250, … }` for `createPromotion` and `replacePromotion` | `definition: { kind: 'percentage', percent: 12.5, … }`, or `'12.5'` |
| `promotion.valueBps` from `getPromotion`, `listPromotions` and the other calls | `promotion.percent`, a number |
| `validatePromo` and `applyPromo` with `{ kind: 'percentage', valueBps: 1000 }` | `{ kind: 'percentage', percent: 10 }` |
| `error.field === 'valueBps'` of `PromoValidationError` and `PromotionError` | `error.field === 'percent'` |

A percentage has at most two decimals. A `createPromotion` that you repeat after the update with the same `operationId` still finds its promotion.
