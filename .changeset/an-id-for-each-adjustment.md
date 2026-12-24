---
"@openprim/inventory": patch
---

`postAdjustment` takes a `holderRef`, an ID of your own for the adjustment, as `postIssue` and `transferStock` do. The same call again books nothing, and another ID books the same thing once more. The same ID with another item, location or quantity throws `InventoryValidationError`. `reason` is only text then, and isn't saved.

**Without a `holderRef` everything stays as it is:** `reason` is the ID, so a second adjustment with the same reason, item, location and quantity books nothing, without an error. Pass a `holderRef` if that can happen in your shop.
