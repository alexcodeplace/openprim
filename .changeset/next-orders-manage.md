---
"@openprim/affiliate": minor
"@openprim/commerce-checkout": minor
"@openprim/commerce-fulfillment": minor
"@openprim/commerce-marketplace": minor
"@openprim/commerce-orders": minor
"@openprim/commerce-orders-react": minor
---

Who does something is what your sign-in returns, `{ userId, capabilities }`, and comes right after the database. A permission with a name takes the place of `isAdmin`. Your own webhooks and timers pass `system`.

```ts
import { system, type Actor } from '@openprim/util/actor'
```

| Before | After |
|---|---|
| `{ userId, isAdmin: true }` | `{ userId, capabilities: ['orders.manage'] }`, or `system` where nobody is signed in |
| `{ userId }` | `{ userId, capabilities: [] }` |
| `{ vendorId }`, `{ userId, vendorId }` | `{ userId, capabilities, vendorId }`. `userId` is always there |
| `getOrderById(db, orderId, actor)` | `getOrderById(db, actor, orderId)` |
| `executeRefund(db, orderId, lines, refund, actor, options)` | `executeRefund(db, actor, orderId, lines, refund, options)` |
| `issueDownloadToken(db, grantId, requester, storage, options)` | `issueDownloadToken(db, requester, grantId, storage, options)` |
| `getCheckoutStatus(deps, orderId, buyer)` | `getCheckoutStatus(deps, buyer, orderId)` |
| `approveVendor(tx, vendorId, admin)`, `suspendVendor(tx, vendorId, admin)` | `approveVendor(tx, actor, vendorId)`, `suspendVendor(tx, actor, vendorId)` |
| `setVendorCommissionRate(tx, vendorId, admin, bps)` | `setVendorCommissionRate(tx, actor, vendorId, bps)` |
| `type Actor` from `@openprim/commerce-orders` (also `/contract`), `@openprim/commerce-orders-react` and `@openprim/commerce-fulfillment` | `type Actor` from `@openprim/util/actor`, and `type OrderActor` from `@openprim/commerce-orders`, which can have a `vendorId` |
| `type CheckoutUser` from `@openprim/commerce-checkout/paypal` and `/stripe`, `type AffiliateUser` from `@openprim/affiliate` | `type Actor` from `@openprim/util/actor`. `capabilities` is an array, and no longer a `Set` |
| `type PurchaseActor` from `@openprim/commerce-checkout/purchase`, `type ProgramActor` from `@openprim/affiliate/programs` and `/welcome` | `type Actor` from `@openprim/util/actor` |
| `AdjustmentNotAllowedError`, `isAdjustmentNotAllowedError` from `@openprim/affiliate` | `PermissionDeniedError`, `isPermissionDeniedError` from `@openprim/util/actor` |

**Give these permissions to the people who had `isAdmin`.** Nobody has one by default:

| Permission | For |
|---|---|
| `orders.manage` | every order, refunds, parcels, and the purchases of a marketplace |
| `vendors.manage` | the sellers of a marketplace: their products, commission, terms, payouts and invoices |
| `affiliate.manage` | the balances of partners, and the partner programs of a marketplace |

- `cancelReadyPurchase` takes `system`, so your timer doesn't need the ID of the buyer.
- `configureSellerTerms`, `reviewSeller`, `sendSellerPayout` and `reviewReferralWelcome` save who decided. They need a person with a UUID, and refuse `system`.
- What is saved stays the same, and a call that was made before the update can be repeated after it.
