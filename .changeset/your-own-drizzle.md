---
"@openprim/db": minor
---

`fromDrizzle` lets the packages use the Drizzle client and the open transaction that your app already has, without a cast: `failOrder(fromDrizzle(tx), orderId, 'canceled')`. Your own handle stays as it is, and both write in the same transaction. The README says which two checks are missing in a transaction that you opened yourself.
