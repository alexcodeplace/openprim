---
"@openprim/commerce-orders": minor
---

`recordRefund` from `@openprim/commerce-orders/returns` saves a refund that your payment provider has made already, for example on its own site. It sends no money, and saves the same refund once. Orders that belong to a purchase keep using `requestOrderRefund`. An order is `refunded` when its total or more went back.
