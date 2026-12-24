---
"@openprim/inventory": patch
---

The cost of goods, the value of the stock and reversals fit together. What came in, plus the goods that a count found extra, is what `getCogs` counts, plus your write-offs, plus what `getValuation` finds in stock.

- `getCogs` counts sales, and goods that a count found missing. A transfer between two of your locations is no sale. What `reverseMovement` took back is subtracted.
- When you sell goods before they arrive, the next goods at that location correct the cost of the sale, whether they come with a receipt or a transfer, and only for the goods that were missing. `getCogs` counts the correction on the day the goods arrive, and never before the day of the sale.
- `reverseMovement` brings sold goods back at their corrected cost, and a reversed transfer keeps the value of the stock.
- `getValuation` with an `asOf` in the past gives the value at that moment for FIFO items, too.
- FIFO sells goods that came at the same moment in the order in which you posted them.
- The guess for goods that are sold before they arrive, and with FIFO the cost of extra goods that a count finds, is the price of the last goods that came in and were not reversed.
- A reversed receipt still goes out at the cost of the oldest goods, or at the average. The README says how to correct a wrong price.

**You have nothing to migrate, and movements that are in your database stay as they are. But these reports can show other numbers than before, also for past months:**

- **`getCogs`, all items:** lower by your transfers and by sales that you reversed.
- **`getCogs`, items that were sold before they arrived:** higher or lower by the corrections. They were in your database, but the report left them out. For a sale from before this update they can still be wrong: versions up to 0.1.7 corrected the goods that were there, too, and left out sales without a `holderRef` and goods that came with a transfer. Compare these sales with your receipts if you need the exact cost.
- **`getValuation`, FIFO items:** other values for dates in the past. For items that were sold before they arrived also today's value and quantity are lower, because goods counted as there that were gone already. While goods are missing, both are below zero, as with the weighted average.
- **`getValuation`, items with the weighted average:** only where you entered something late, with a date before movements that were there already.
