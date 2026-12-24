---
"@openprim/commerce-orders": minor
"@openprim/commerce-orders-react": minor
"@openprim/commerce-marketplace": minor
"@openprim/commerce-marketplace-react": minor
---

An order shows buyers and sellers what they need. `getOrderById` and `listOrders` give everything only with `orders.manage`, or for `system`.

| Before | After |
|---|---|
| `getOrderById(db, { ...user, vendorId }, orderId)` and `listOrders(db, { ...user, vendorId })` return a `StoredOrder` for what this seller sold | a `VendorOrder`, from `@openprim/commerce-orders`, which has no `buyerRef`. What they bought themselves is still a `StoredOrder`: `if ('buyerRef' in order)` tells them apart |
| `getVendorOrders(db, user)` of `@openprim/commerce-marketplace` returns `Page<Order>` | `Page<VendorOrder>` |
| `order.fulfillmentState.steps[stepId]` has the whole result that you saved with `recordStep` | the same with `orders.manage`. Buyers and sellers get `kind`, `lineId`, `status`, `carrierName`, `trackingNumber`, `trackingUrl` and `sentAt`, as far as they are text |
| `buyerRef` of an `OrderView` in `@openprim/commerce-orders-react` | can be missing, for a seller |
| `useVendorOrders()` of `@openprim/commerce-marketplace-react` has a `Page<Order>` | `Page<VendorOrderView>`, without `buyerRef` |

- **Does a seller send parcels?** The name and the address are in `shipment.address`, as before, and `markSent` returns them.
- **Does your server read orders in the name of a buyer or seller, and need more?** Read with `system` from `@openprim/util/actor`, and send on only what they may see.
- What is saved stays the same.
- **In the browser, update `@openprim/commerce-orders-react` and `@openprim/commerce-marketplace-react` together with your server,** because earlier versions expect a `buyerRef` in every order.
