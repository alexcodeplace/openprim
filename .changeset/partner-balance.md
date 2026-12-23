---
"@openprim/affiliate": minor
---

Three calls for the balance of a partner, which apps had to write themselves:

- `reverseCommission` takes a commission back after a refund, all of it or a part, once per refund. It works while the commission is on hold and after that, and leaves a debt when the money is spent. **Call it for every refund. Without it, partners keep the commission for sales that didn't last.**
- `spendBalance` pays for a purchase with the balance, and returns how much it took.
- `adjustBalance` corrects a balance by hand, for users with the permission `affiliate.manage`. It saves who did it.

If you wrote entries of the type `refund_clawback` yourself, they count: `reverseCommission` takes back only what is left.
