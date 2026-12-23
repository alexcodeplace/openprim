---
"@openprim/commerce-orders": patch
---

`executeRefund` has a limit per line now, also for administrators. Before, only the order total was checked, so 45.00 could go back on a line of 30.00. The limit is the line's own price, and the order's tax and shipping as far as other lines did not use them, so a refund of what the buyer paid is never refused. It throws `RefundExceedsPaidError` with the new `context.orderLineId`.

If your app writes a refund for the whole order on its first line, spread it over the lines. The refund that gives back the last of the order may still be on any line. Nothing changes in the database.
