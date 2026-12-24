---
"@openprim/commerce-fulfillment": minor
"@openprim/commerce-orders": minor
"@openprim/commerce-checkout": minor
"@openprim/commerce-checkout-react": patch
---

A refund ends the voucher or the download it was for, and buyers no longer get the split of an order.

**Vouchers and downloads**

- `redeemVoucher` throws `VoucherRefundedError`, and `issueDownloadToken` throws `DownloadRefundedError`. **Show your own message for them**, with `isVoucherRefundedError` and `isDownloadRefundedError`. While a refund is under way `error.pending` is true, and if the payment provider refuses it, the voucher or download works again.
- When a part of a line was refunded, the rest stays usable: with one of three vouchers refunded, any two still work.
- Refunds of a purchase with `requestOrderRefund` count as many units as their money pays back.
- If your buyers may keep what they have after a refund, pass `allowRefunded: true`.
- Both functions read the tables of commerce-orders now. If your database doesn't have them, pass `allowRefunded: true`.
- `refundedUnits` of commerce-orders tells you how many units of each line were refunded.

**Orders**

- `getOrderById` and `listOrders` leave `splits` empty for a buyer. **If your server reads an order as its buyer and uses `splits`, read it as somebody with the permission `orders.manage`, or with `system`.** Vendors still get their own.
- The `order` of a purchase has one split with the whole total, and no longer says how the money is shared out. Every version of `@openprim/commerce-checkout-react` reads it. The new one also reads a purchase without splits.
