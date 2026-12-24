---
"@openprim/billing": minor
---

One set of calls for PayPal subscriptions, with short names. `createSubscription` and `getSubscription` return the subscription itself, with `approvalUrl` in it as long as the buyer has to agree.

| Before | After |
|---|---|
| `paypal.createSubscriptionCheckout(input)` returns `{ snapshot, approvalUrl }` | `paypal.createSubscription(input)` returns `{ id, state, planId, …, approvalUrl }` |
| `paypal.getSubscriptionCheckout(id)` returns `{ snapshot, approvalUrl }` | `paypal.getSubscription(id)` returns `{ id, state, planId, …, approvalUrl }` |
| `paypal.getSubscriptionSnapshot(id)` | `paypal.getSubscription(id)` |
| `paypal.changeSubscriptionState({ subscriptionId, action: 'cancel', reason, idempotencyKey })` | `paypal.cancelSubscription({ subscriptionId, reason, idempotencyKey })`, and the same with `suspendSubscription` and `activateSubscription` |
| the older `paypal.createSubscription({ idempotencyKey, planId, currentPeriod })`, without a page to agree on | `paypal.createSubscription({ idempotencyKey, planId, customId, returnUrl, cancelUrl })` |
| the older `paypal.getSubscription(id)` with `status` and `currentPeriod` | `paypal.getSubscription(id)` with `state`, `startAt`, `lastPayment` and `nextBillingAt` |
| the older `paypal.cancelSubscription(id)` | `paypal.cancelSubscription({ subscriptionId, reason, idempotencyKey })` |
| `ingestWebhook`, `buildChargeKey`, `SubscriptionProvider`, `SubscriptionWebhookProvider`, `IngestWebhookDeps`, `CreateSubscriptionInput`, `ParsedSubscriptionWebhook`, `Subscription`, and what they threw, from `@openprim/billing/subscriptions` | gone. `ingestWebhook` from `@openprim/billing` books the payments of subscriptions |
| `paypal.reconcileSaleRefund(request)` | `paypal.refundSale(request)`, once for each refund |
| `paypal.parseWebhook(headers, raw)` | `paypal.parseWebhook(raw, headers)` |
| types `PaypalSubscriptionSnapshot`, `PaypalSubscriptionCheckout`, `PaypalSubscriptionCheckoutInput`, `PaypalSubscriptionRecord` | `PaypalSubscription` and `PaypalSubscriptionInput` |

**Do you have a `settlementPreflight`? Find the subscription by `event.subscriptionId` there.** `event.chargeKey` is PayPal's ID for the payment, as it is in `dispatch`. Before, it was the subscription and the month, and only there. If your check still looks for that, it turns the payment away.

Payments that earlier versions booked are found as before, and none is booked twice.
