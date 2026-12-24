---
"@openprim/inventory": patch
---

The cost of goods, the value of the stock and reversals fit together: what your goods cost when they came in is what `getCogs` counts, plus your write-offs, plus what `getValuation` finds in stock.

- `getCogs` counts sales, and goods that a count found missing. A transfer between two of your locations is no sale. What `reverseMovement` took back is subtracted.
- When you sell goods before they arrive, the next goods at that location correct the cost of the sale, whether they come with a receipt or a transfer. `getCogs` counts the correction on the day they arrive.
- `reverseMovement` brings sold goods back at their corrected cost, and a reversed transfer keeps the value of the stock.
- `getValuation` with an `asOf` in the past gives the value at that moment for FIFO items, too.

You have nothing to migrate, but reports for past months can show other numbers than before: `getCogs` goes down by your transfers and reversed sales, and changes by the corrections of sales below zero. Movements that are in your database stay as they are.
