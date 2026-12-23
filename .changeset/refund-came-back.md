---
"@openprim/commerce-orders": minor
"@openprim/commerce-checkout": minor
---

An order goes back to the status it had when its refund fails at the bank, days after your provider made it.

- **Call the new `recordRefundFailed` of `@openprim/commerce-orders/returns` when your webhook gets `refund_failed`**, next to `confirmRefundFailed`. The refund doesn't count any more, and vouchers and downloads can be used again. Save it with `recordRefund` when you have paid the buyer in another way.
- `paypalCheckout` and `stripeCheckout` do it by themselves, and tell you through `report` that the buyer still waits. What wasn't delivered yet stays here until you decide.
- The lines of a purchase keep what the buyer paid for them. So a line with a discount counts as refunded in full once all of that went back. Purchases made before this version stay as they are.
