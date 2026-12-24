---
"@openprim/inventory": patch
---

`reverseMovement` takes goods out at the price at which they came in. Ten bought for 5 each, and two entered for 50 by mistake and reversed, are worth 50 again, with FIFO and with the weighted average. Before, the wrong price stayed in the stock.

- What was sold, written off or moved to another location since then gets the cost that it has without the reversed goods. `getCogs` counts the difference on the day of the reversal. **Post the receipt with the right price first, and then reverse the wrong one.** The other way round, goods that are gone already are missing until the next ones arrive. Then `getCogs` counts the correction, also when they were moved or written off and not sold.
- This is so for receipts, for adjustments and counts that added goods, and for goods that came back with a reversed sale. A reversed transfer works as before.
- When the saved stock isn't what the movements say, such as after some sales below zero with version 0.1.7 or earlier, the goods go out at the cost of the oldest ones or at the average, as before.
- **Reversals from before this update stay as they are.** If one of them took back a wrong price, correct the stock value yourself.
- The guess for goods that are sold before they arrive, and with FIFO the cost of extra goods that a count finds, is the price of the last goods that came in and were not reversed.
