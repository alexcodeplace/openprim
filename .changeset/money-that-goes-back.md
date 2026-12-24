---
"@openprim/billing": minor
"@openprim/commerce-checkout": minor
"@openprim/ledger": patch
---

Money that pays for nothing reaches your app, through the new `onProblem`. It gets the payment's ID, amount and currency, so a person can look at it and send it back.

- **Pass `onProblem` to `ingestWebhook` of `@openprim/billing` and to your checkout.** One function fits both. Without it, such a payment is written to `console.error`.
- `second_payment`: a buyer paid twice for one charge key with Stripe. The second payment has an entry of its own in the ledger, so the ledger is right before and after you send it back. `dispatch` doesn't get it when `onProblem` is set. This needs the new `@openprim/ledger`, and finds payments whose first one was booked with this version.
- `late_payment`: money came for an order that had failed or was cancelled, and there is no `onLatePayment`. The webhook of `makeSettlementDispatch` answers 200 for both kinds now, once your app has them. It was a 500 until the provider gave up. When `onProblem` throws, the event comes again.
- Only two payment intents of Stripe are two payments for certain. With other IDs it can be one payment under two names, such as `pi_1` and `ch_1`. Such a payment is not booked again, and `console.error` tells you to look at both.

In `@openprim/ledger`, `appendEntry` takes `returnExisting`, and says in `existing` what is saved under a key that is taken.
