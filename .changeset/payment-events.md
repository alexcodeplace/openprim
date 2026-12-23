---
"@openprim/billing": minor
"@openprim/ledger": patch
---

Webhooks check more, and every payment and refund counts once. **Update `billing` and `ledger` together, and stop the old version before the new one takes webhooks.**

**PayPal subscriptions**

- `PAYMENT.SALE.COMPLETED` and `PAYMENT.SALE.REFUNDED` are looked up in PayPal's API, and the event has what PayPal says there. When that isn't possible nothing is booked, and PayPal sends the message again. The provider that takes your webhooks needs the real `clientId` and `clientSecret`, and `apiBaseUrl` for the sandbox.
- `chargeKey` of such a payment is PayPal's ID for it, the same as `providerRef`. It was the subscription and the month. **If you look up payments by `chargeKey`, use `providerRef` for the ones you have already.** Each payment has an entry of its own in the ledger, also when there are several in a month. Entries of earlier versions are recognised and not booked again.
- **If your plans charge more than once a month, compare your ledger with PayPal's list of payments.** This books the missing ones, and leaves out what is there, also under the month:

  ```ts
  for (const { id, state, at, gross } of await paypal.listSubscriptionTransactions({ subscriptionId, startAt, endAt })) {
    if (state !== 'COMPLETED') continue // Look at refunded ones yourself.
    const amount = Number(gross.amountMinor)
    await confirmSettlement(id, { amount, currency: gross.currency, providerRef: id, subscriptionId, period: at.slice(0, 7), paidAt: at }, { ledger, db })
  }
  ```
- A refund event names the payment in `providerChargeId`, and the subscription.
- `refundSale` returns `refundKey`, the one that the webhook has for the same refund. **If you book the answer, book it under that key** and pass `providerRef`, `providerChargeId` and `requestKey`, the key you sent. The README has an example. Then it counts once, also when you book the event, and with an entry that an earlier version made under the month or under the key you sent.
- **Did you book the answer of `refundSale` under a key of your own in the last three days before the update?** PayPal may still send the message about it, and the message doesn't know your key. Skip it in `dispatch` when you have a refund with `event.providerRef` already.
- `reviseSubscription` returns the approval page of a plan change. When PayPal accepted the change but its link is an unknown one, the result has `approvalProblem`. Treat such a change as waiting.

**All providers**

- `dispatch` runs once for a payment or refund, also when the provider reports it in several events. Your `DedupStore` gets more IDs for that, such as `stripe:refund:re_1`. Its ID column has to be text, as in the documentation.
- A webhook message can have up to one mebibyte. PayPal's can be up to four days old.
- Requests to PayPal and Morning don't follow redirects. One is an error like any other answer that isn't a success.
- Morning: `eventId` of a payment is `payment:` and Morning's ID for it.
- Stripe: events of connected accounts, and test events for a live key, have the kind `other`. If you take payments directly on connected accounts, handle them in `dispatch` with `event.raw`.
- Stripe: a refund that fails after it succeeded has the new kind `refund_failed`. Until now it was `other`, and `raw` is still there. A `switch` over all kinds needs a case for it. `confirmRefundFailed` books the money back. Subscribe your webhook to `refund.failed`.
- `claimIntent` of your `IntentStore` can return `{ status: 'settled', amount, currency, providerRef }` instead of `'settled'`. **Change it, so that `settleCharge` can compare a repeated charge with what was paid.** It throws `ChargeConflictError` when they differ.
- PayPal: `refund` compares the payment with `chargeKey`, and IDs are checked before a request. Both are an `InvalidRequestError`.
