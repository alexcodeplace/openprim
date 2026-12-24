---
"@openprim/billing": minor
"@openprim/ledger": patch
---

Webhooks check more, and every payment and refund counts once. **Update `billing` and `ledger` together, and stop the old version before the new one takes webhooks.** With an older `ledger`, a payment or refund that may be booked already throws `LedgerOutdatedError` and says which version to install. **If you pass a function of your own around `appendEntry`, pass `appendEntry.knowsSameAs` on, too:** `{ appendEntry: Object.assign(yours, { knowsSameAs: appendEntry.knowsSameAs }) }`. `{ appendEntry }` fits as it is now, without a cast.

**PayPal subscriptions**

- **Try one payment and one refund in PayPal's sandbox before you go live.** This part follows PayPal's documentation and was tested against a copy of its API, not with a real account yet.
- `PAYMENT.SALE.COMPLETED` and `PAYMENT.SALE.REFUNDED` are looked up in PayPal's API, and the event has what PayPal says there. When that isn't possible nothing is booked, and PayPal sends the message again. The provider that takes your webhooks needs the real `clientId` and `clientSecret`, and `apiBaseUrl` for the sandbox.
- `chargeKey` of such a payment is PayPal's ID for it, the same as `providerRef`. It was the subscription and the month. **If `dispatch` looks something up by `chargeKey`, use `event.subscriptionId` for the subscription, and `event.providerRef` for the payments you have already.** `settlementPreflight` still gets the subscription and the month as `chargeKey`, so a lookup there works as before. `event.subscriptionId` is the better way there, too. Each payment has an entry of its own in the ledger, also when there are several in a month. Entries of earlier versions are recognised and not booked again.
- **If your plans charge more than once a month, compare your ledger with PayPal's list of payments.** This books the missing ones, and leaves out what is there, also under the month:

  ```ts
  for (const { id, state, at, gross } of await paypal.listSubscriptionTransactions({ subscriptionId, startAt, endAt })) {
    if (state !== 'COMPLETED') continue // Look at refunded ones yourself.
    const amount = Number(gross.amountMinor)
    await confirmSettlement(id, { amount, currency: gross.currency, providerRef: id, subscriptionId, period: at.slice(0, 7), paidAt: at }, { ledger, db })
  }
  ```
- A refund event names the payment in `providerChargeId`, and the subscription.
- `PAYMENT.CAPTURE.REFUNDED` is looked up, too. It still has the kind `other`, and `raw.resource` is the refund as PayPal's API has it.
- `refundSale` returns `refundKey`, the one that the webhook has for the same refund. **If you book the answer, book it under that key** and pass `providerRef`, `providerChargeId` and `requestKey`, the key you sent. The README has an example. Then it counts once, also when you book the event, and with an entry that an earlier version made under the month or under the key you sent.
- **Do you keep booking the answer of `refundSale` under a key of your own?** `refundSale` sends the key to PayPal as the invoice number when it has only letters, digits and hyphens. The event has it as `requestKey`, so pass the whole event to `confirmRefund` and the refund counts once. PayPal's message doesn't know your key in these two cases. Skip its event in `dispatch` when you have booked the refund:

  - in the first four days after the update, for refunds you sent before it
  - for as long as your keys have other characters, such as `:`

  You have booked it when a refund of yours has `event.providerRef` as PayPal's ID. If you didn't save that ID, compare the payment (`event.providerChargeId`), the amount and the day.
- **Did you book both the answer of `refundSale` and PayPal's message until now?** Then a refund can be in your ledger twice, under your key and under the subscription and the month. This lists the pairs. Compare them with PayPal before you correct anything, because two refunds of the same amount look alike:

  ```sql
  SELECT theirs.idempotency_key, yours.idempotency_key, theirs.delta, theirs.currency, theirs.created_at
  FROM ledger_entries theirs
  JOIN ledger_entries yours ON yours.delta = theirs.delta AND yours.currency IS NOT DISTINCT FROM theirs.currency
    AND yours.created_at BETWEEN theirs.created_at - INTERVAL '4 days' AND theirs.created_at + INTERVAL '4 days'
  WHERE theirs.delta < 0 AND theirs.idempotency_key LIKE 'refund:I-%' AND yours.idempotency_key NOT LIKE 'refund:I-%';
  ```
- When PayPal describes a payment without its subscription, the list of the subscription's payments says whether it belongs there.
- `reviseSubscription` returns the approval page of a plan change. When PayPal accepted the change but its link is an unknown one, the result has `approvalProblem`. Treat such a change as waiting.

**All providers**

- `dispatch` runs once for a payment or refund, also when the provider reports it in several events. **Your `DedupStore` gets two IDs for such an event now:** the event's own, and one for the payment or refund, which starts like `stripe:refund:` and has at most 64 characters. PayPal's events have a third one, for the delivery. The ID column has to be text, for 64 characters or more. If you test which IDs your store has, add these.
- The payments and refunds you handled before the update have no such ID. When the provider sends another event about one of them, `dispatch` runs once more for it. The ledger still has it once.
- A webhook message can have up to one mebibyte. PayPal's can be up to four days old.
- Requests to PayPal and Morning don't follow redirects. One is an error like any other answer that isn't a success. Every request to PayPal has 15 seconds.
- PayPal's certificates are read from its API hosts only.
- Morning: `eventId` of a payment is `payment:` and Morning's ID for it. Any other event has `delivery:` and the ID of the delivery.
- Stripe: events of connected accounts, and test events for a live key, have the kind `other`. If you take payments directly on connected accounts, handle them in `dispatch` with `event.raw`.
- Stripe: a refund that fails after it succeeded has the new kind `refund_failed`. Until now it was `other`, and `raw` is still there. A `switch` over all kinds needs a case for it. `confirmRefundFailed` books the money back. Subscribe your webhook to `refund.failed`.
- `claimIntent` of your `IntentStore` can return `{ status: 'settled', amount, currency, providerRef }` instead of `'settled'`. **Change it, so that `settleCharge` can compare a repeated charge with what was paid.** It throws `ChargeConflictError` when they differ. A row with the status `pending` counts as `'pending'`.
- PayPal: `refund` compares the payment with `chargeKey`, and IDs are checked before a request. Both are an `InvalidRequestError`.
