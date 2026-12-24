---
"@openprim/util": minor
"@openprim/auth-react": patch
---

`can` and `assertCan` take `capabilities` as a list or as a set. Anything else, such as one text, gives no right. `RequireCapability` shows its children only for a list, too.
