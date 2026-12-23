---
"@openprim/commerce-inventory": patch
---

`reserve` no longer sells the last item twice when your transactions run at "repeatable read" or "serializable". At "read committed", the default of PostgreSQL, it was right already.

At the two higher levels, the functions of this package now throw `StockReservationError` with the new code `STOCK_RESERVATION_RETRY` when another transaction was in the way, instead of the bare error of PostgreSQL. Run the whole transaction again then. The new `isRetryableStockError` recognises it, and also a conflict that PostgreSQL only reports at commit. A deadlock gives the same error at every level. If you have a retry loop that looks for the code of PostgreSQL in `error.cause.code`, it keeps working.

A cart that asks for its hold again no longer gets one that is being released or swept at that moment. `updated_at` of the stock row now changes when stock is held. There is no migration.
