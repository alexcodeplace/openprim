---
"@openprim/billing": minor
"@openprim/commerce-checkout": minor
"@openprim/commerce-orders": minor
"@openprim/commerce-marketplace": minor
---

Payments have their amounts as bigint, like every other package: `5000n` is 50.00 EUR. So nothing has to be converted between an order and its payment any more. What is saved doesn't change, and no table does.

**`JSON.stringify(event)` throws now, because JSON has no bigint.** TypeScript doesn't show it. If you put a payment event, a result or a payment problem into a job, a queue or a log, write `event.amount.toString()` there, and read it with `BigInt()`. The errors with an amount in `context` are the same.

## Calls

| Before | After |
| --- | --- |
| `provider.charge({ chargeKey, amount: 5000, currency })`, and the same in `settleCharge` | `amount: 5000n`. From an order: `amount: order.total`, without `Number()` |
| `stripe: { connectDestination, applicationFeeAmount: 500 }` in `charge` | `applicationFeeAmount: 500n` |
| `provider.refund({ refundKey, chargeKey, refundId, amount: 500 })`, and the same in `refundCharge` | `{ …, amount: 500n, currency: 'EUR' }`. `currency` is new and required, and has to be the one of the payment |
| `payments.refund({ refundKey, providerChargeId, amount: 500 })` of Stripe | `{ …, amount: 500n, currency: 'EUR' }` |
| `payments.readCharge` and `cancelCharge` of Stripe with `amount: 5000` | `amount: 5000n` |
| `paypal.captureOrder` and `readCapture` with `amount: 5000` | `amount: 5000n` |
| `confirmSettlement(chargeKey, { amount: 5000, … }, bag)` | `amount: 5000n` |
| `confirmRefund` and `confirmRefundFailed(refundKey, { amount: 500, … }, bag)` | `amount: 500n` |
| `resolveChargeOutcome` answers `{ settled, providerRef, amount: 5000, currency }`, in `reconcileCharge` and `reconcileOpenCharges` | `amount: 5000n` |
| `settleCheckout(deps, orderId, providerRef, 5000)` | `settleCheckout(deps, orderId, providerRef, 5000n)` |
| `toMinorUnits(5000)` of `@openprim/billing` | removed. `BigInt(5000)` does the same |

An amount that is no bigint is an error, before anything is saved or sent.

## What you get

| Before | After |
| --- | --- |
| `event.amount` of every webhook event is `5000` | `5000n`. `BigInt(event.amount)` still works, and `event.amount === 5000` is never true |
| `event.amountMinor` of a settlement from PayPal subscriptions | removed: `event.amount` |
| `amount` in the results of `charge`, `refund`, `readCharge`, `cancelCharge`, `captureOrder` and `readCapture` | bigint, also in `refundedAmount` and `refunds[].amount` |
| `paypalEventRefund(event)?.amount` | bigint |
| `onLatePayment({ order, providerRef, amount, currency })` and `onProblem({ kind, amount, … })` | `amount` is a bigint |
| `dispatch.request.amount` of `claimPurchaseCharge` in `@openprim/commerce-marketplace/purchase` | bigint |
| `error.context.amount` of `ChargeConflictError` and `RefundExceedsPaidError` | bigint |
| `error.context.value` of `InvalidAmountError` | a text, such as `'-1'` |

## What you write yourself

| Before | After |
| --- | --- |
| a `refund` function for `executeRefund` and `reconcileStuckRefunds` gets `{ refundKey, chargeKey, refundId, amount: 500 }` | it gets `amount: 500n` and also `currency`. It answers with `amount: 500n` |
| an `IntentStore` of your own gets `claimIntent(chargeKey, { amount: 5000, currency })` | it gets `amount: 5000n`, and gives a bigint back from `claimIntent` and `listUnsettledIntents`. A column with BIGINT stays: with Drizzle, declare it as `bigint('amount', { mode: 'bigint' })` |
| a `PaymentProvider` or `onePerCart` of your own | gets and gives every amount as bigint. A provider can have `checkAmount(amount, currency)`, which throws for an amount that it can never take |
| `plainAmount(amount, 'a hold')` and `money(amount, currency)` of `@openprim/billing/holds` | gone. `holdProvider` checks the amount before it calls you, and `Number(amount)` makes a plain number for your provider |
| `chargeIntents` of `@openprim/billing/store-db`: `row.amount` is `5000` | `5000n`. The column is the same |

`HoldRequest` and `SavedChargeRequest` had bigint already. Holds and saved payment methods don't change.

Orders above 90 trillion in the smallest unit were refused before. Now only the providers have a limit.
