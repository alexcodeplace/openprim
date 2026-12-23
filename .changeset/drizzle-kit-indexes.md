---
"@openprim/commerce-inventory": patch
"@openprim/commerce-orders": patch
"@openprim/inventory": patch
---

Drizzle Kit makes the same indexes as `pushSchema` now. Five were missing from the tables:

- `uq_active_holder` (unique) and `ix_active_sku` on `stock_reservation`
- `ix_order_line_order` on `order_line`, `ix_refund_intent_order` on `refund_intent`
- `uq_stock_location_default_per_tenant` (unique) on `stock_location`

If you only use `pushSchema`, nothing changes. If you ran `drizzle-kit push` on tables that `pushSchema` made, it dropped these indexes: run `pushSchema` again after the update.

If you use Drizzle Kit, run `drizzle-kit generate` and `drizzle-kit migrate` after the update. Two of the indexes are unique. If one holder has two open holds for one item, or one tenant has two default locations, the migration fails and changes nothing. The README of commerce-inventory shows how to find and release such holds.
