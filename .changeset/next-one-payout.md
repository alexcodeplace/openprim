---
"@openprim/affiliate": minor
"@openprim/billing": minor
---

One way to pay partners, and it works with Stripe: `requestReviewedPayout`, `sendReviewedPayout` and `reconcileReviewedPayout` from `@openprim/affiliate/payouts`. A person approves each payout, and nothing is sent twice when an answer gets lost. `stripe(…)` and `PaypalProvider` both know how to send.

**Before you send payouts with this version, stop the servers of the earlier one and run `adoptOldPayouts(db, { currency })` once.** It gives the payouts that are still open their place here. The README says what to do with each group that it returns. Payouts that have ended stay as they are, and no table changes.

| Before | After |
|---|---|
| `settlePayout(db, executor, { payoutId })` | `sendReviewedPayout(db, stripe({ … }), { payoutId, approval: { kind: 'manual', actorId } })` from `@openprim/affiliate/payouts` |
| your own `PayoutExecutor` with `transfers.create` | `stripe({ secretKey, webhookSecret })` from `@openprim/billing/stripe` |
| a row in `affiliatePayoutsTable` that you insert, and `debitPayoutInTx(tx, userId, payoutId, amountMinor)` | `requestReviewedPayout(db, { payoutId, provider, currency, amountMinor, minimumMinor, recipient, funding })`, or `requestReviewedPayoutInTransaction(tx, …)` |
| status `approved`, set by your app | gone. Sending is what approves a payout |
| `sweepStuckPayouts(db, minutes, executor)` | `reconcileReviewedPayout(db, provider, { payoutId })` for each payout that has not ended |
| `resolveStuckPayout(db, { payoutId, outcome: { status: 'paid', externalRefs } })` | `reconcileReviewedPayout(db, provider, { payoutId, providerRef })` |
| `resolveStuckPayout(db, { payoutId, outcome: { status: 'not_sent', reason } })` | `releaseUnsentPayout(db, { payoutId })` |
| `cancelPayout(db, { payoutId })` returns true or false | `cancelReviewedPayout(db, { payoutId, funding })` returns the payout, and throws `PAYOUT_ALREADY_SENT` when it is under way |
| `debitPayoutInTx`, `restorePayoutDebitInTx`, `verifyPayoutReadyForSettlement`, `ensurePayoutLedgerDebit` from `@openprim/affiliate` | gone. The calls above do it |
| types `PayoutExecutor`, `PayoutDestination`, `SettlePayoutInput`, `SettlePayoutResult`, `StuckPayoutSweep` | gone. `PayoutProvider` from `@openprim/billing/payouts` |
| the columns `stripe_transfer_id` and `stripe_payout_id` of `affiliate_payouts` | `provider_ref` of `affiliate_payout_transfers`. The old ones stay for old payouts |

- **Stripe pays out to the partner's bank by the schedule of their account.** If your executor called `payouts.create`, and you set the accounts to manual payouts, set them back to daily.
- **New for your own providers:** `PayoutProvider` can have `findPayout(request)`, which looks up a payout whose answer was lost.
