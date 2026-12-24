---
"@openprim/entitlements": patch
---

`plans.assertRoom` throws a `TypeError` in a transaction at the isolation level `serializable`, as it does at `repeatable read`. Such a transaction can count what was there before it waited. Use `read committed`, the usual level in Postgres.
