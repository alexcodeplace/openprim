---
"@openprim/billing": minor
"@openprim/commerce-checkout": minor
"@openprim/ledger": patch
---

Money that pays for nothing reaches your app, through the new `onProblem`. It gets the payment's ID, amount and currency, so you can send it back.

- **Pass `onProblem` to `ingestWebhook` of `@openprim/billing` and to your checkout.** One function fits both. Without it, such a payment is written to `console.error`.
- `second_payment`: a buyer paid twice for one charge key. The second payment has an entry of its own in the ledger, so the ledger is right before and after you send it back. `dispatch` doesn't get it when `onProblem` is set. This needs the new `@openprim/ledger`, and finds payments whose first one was booked with this version.
- `late_payment`: money came for an order that had failed or was cancelled, and there is no `onLatePayment`. The webhook of `makeSettlementDispatch` answers 200 for both kinds now, once your app has them. It was a 500 until the provider gave up. When `onProblem` throws, the event comes again.
- **Do you have a provider of your own?** `providerRef` in its events has to name the payment, the same one in every event about it.

**`@openprim/billing/subscriptions`: return `paymentId` from `parseWebhook`, the provider's ID for the payment, and `paidAt`.** Each payment is booked by itself then, also when there are several in a month. Payments that are booked under the month are recognised. The event you get back has the payment as `chargeKey` and `providerRef`; find the subscription by `subscriptionId`. Without `paymentId`, one payment per month is booked as before, and another event for that month is written to `console.error`. If you had plans that charge more than once a month, compare your ledger with the provider's list of payments.

In `@openprim/ledger`, `appendEntry` takes `returnExisting`, and says in `existing` what is saved under a key that is taken.
