---
"@openprim/commerce-orders": minor
"@openprim/commerce-checkout": minor
"@openprim/commerce-marketplace": patch
---

`markPaid` and `failOrder` say what happened, and take an order that nobody has started to pay. So you no longer read and lock the order first.

| Before | After |
| --- | --- |
| `await failOrder(tx, orderId, reason)` returns nothing | true when this call ended the order, and false when it was paid or had ended before |
| `failOrder` for a paid, refunded, delivered or cancelled order throws `OrderNotChargeableError` | returns false, and changes nothing |
| `failOrder` for an order that is `pending` throws | the order fails, and returns true |
| `claimForCharge(tx, orderId)`, then `markPaid(tx, orderId, paymentId)`, for money that came without a checkout | `markPaid(tx, orderId, paymentId)` |
| `markPaid` for an order that is `pending` throws `OrderNotChargeableError` | the order is paid, and returns true |
| `failCheckout(deps, orderId, reason)` of `@openprim/commerce-checkout` for an order that is `pending` returns false | the order fails, `onFail` runs, and it returns true |

**Do you give something back after `failOrder`, such as stock? Do it only when it returns true.** It threw for a paid order before, so the lines after it didn't run. TypeScript doesn't show this.

`tx` in `onSettle` and `onFail` of the checkout has the type `PostgresTransaction`, so `consume(tx, …)`, `release(tx, …)` and `releasePromo(tx, …)` take it without a cast. Functions that you wrote for `Transaction` still fit.

Money that comes for an order that has ended still throws in `markPaid`, and the checkout still hands it to `onLatePayment` or `onProblem`.
