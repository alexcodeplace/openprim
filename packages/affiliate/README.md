# Affiliate

Partners send you buyers, and get a part of what those buyers pay. It remembers who sent whom, books the commissions, takes them back after a refund, and pays partners through Stripe or PayPal once you approve.

More on the package page: [openprim.net/packages/affiliate](https://openprim.net/packages/affiliate)

```sh
npm install @openprim/affiliate @openprim/ledger @openprim/db drizzle-orm
```

Make the tables once, the ones of the ledger first. Or use your Drizzle migrations:

```ts
import { pushSchema } from '@openprim/affiliate'
import { pushAccountsSchema } from '@openprim/ledger/accounts'

await pushAccountsSchema(db) // `db` is a client of `@openprim/db`
await pushSchema(db)
```

Programs with links of their own, for purchases from several sellers, are in `@openprim/commerce-marketplace`.

## Refunds, spending and corrections

`accrueCommission` books a commission, and the other calls change it later. Each runs in your transaction, and counts once when you
repeat it:

```ts
import { accrueCommission, adjustBalance, reverseCommission, spendBalance } from '@openprim/affiliate'

// A buyer whom the partner sent has paid. The partner can use the money after `matureAt`, for example in 30 days.
await accrueCommission(tx, { userId, amountMinor: 500n, entryType: 'affiliate_commission', sourceType: 'purchase', sourceId: purchaseId, matureAt })

// The buyer got money back, so the partner gives back their part of it. `purchaseId` is the `sourceId` of the commission.
await reverseCommission(tx, { sourceType: 'purchase', sourceId: purchaseId, refundId, amountMinor })

// The partner buys something with their balance. Take `paid` off the total.
const paid = await spendBalance(tx, { userId, purchaseId, upTo: orderTotal })

// Support corrects a balance. `user` is what your sign-in returns, and needs the permission `affiliate.manage`.
await adjustBalance(tx, user, { userId, key: ticketId, amountMinor: -500n, memo: 'Paid twice in May' })
```

- **Call `reverseCommission` for every refund.** Without it the partner keeps the commission for a sale that didn't last. While the
  commission is on hold, it comes off that. When the money is spent already, a debt stays, and the next commissions pay it first.
- A refund of a part takes back what you say, and never more than is left of the commission.
- Did one purchase give a commission and a reward? Call `reverseCommission` for each, with the same `refundId` and its `entryType`.
- Does an order fail that was paid with `spendBalance`? Give the money back with `adjustBalance`, as `system` in your webhook, once per order through its `key`, and use
  a new `purchaseId` for the next order.
- What you add with `adjustBalance` can be spent, but not paid out.

## Paying partners

A partner asks for their money, a person approves it, and it's sent once. With Stripe you need no code of your own for the sending:

```ts
import { stripe } from '@openprim/billing/stripe'
import { reconcileReviewedPayout, requestReviewedPayout, sendReviewedPayout } from '@openprim/affiliate/payouts'

const payments = stripe({ secretKey, webhookSecret })

// 1. The partner asks. The amount comes off their balance.
await requestReviewedPayout(db, {
  payoutId, provider: 'stripe', currency: 'EUR', amountMinor: 5_000n, minimumMinor: 1_000n,
  recipient: { kind: 'account', id: stripeAccountId },
  funding: { kind: 'affiliate', ownerId: userId, enrollmentId },
})

// 2. A person approves, and the money moves to the partner's Stripe account. Stripe sends it on to their bank.
await sendReviewedPayout(db, payments, { payoutId, approval: { kind: 'manual', actorId: adminId } })

// 3. A timer asks about payouts whose `state` is not final: `submitting`, `submitted`, `pending` or `unknown`.
await reconcileReviewedPayout(db, payments, { payoutId })
```

- **Nothing is sent twice.** When Stripe's answer gets lost, the payout is `unknown`, and the timer looks the transfer up. Only when Stripe
  says no does the money go back into the balance.
- **Stripe can say no,** for example because your own balance there is too low. The payout is `failed` then, with a code such as
  `STRIPE_BALANCE_INSUFFICIENT`. The partner can ask again.
- **PayPal** works the same: `provider: 'paypal'`, `paypal(…)`, and an email address as the recipient.
- **No transfer to be found after a day?** Look at Stripe for the transfer group `payout:` with the payout's ID, such as `payout:6a29…`. If there is none, call
  `releaseUnsentPayout(db, { payoutId })`, which gives the money back.

### Payouts from before

Did you pay partners with `settlePayout`? Then run this once after the update, when no server of the earlier version runs any more and before anything
sends payouts:

```ts
import { adoptOldPayouts } from '@openprim/affiliate/payouts'

const { ready, unknown, cancelled, left } = await adoptOldPayouts(db, { currency: 'ILS' })
```

- `ready`: were requested or approved. Send each one with `sendReviewedPayout`, or cancel it.
- `unknown`: were under way. Look for the transfer at Stripe by the partner's account, the amount and the date, because your own code made it and it
  may have no transfer group. If there is one, pass it on: `reconcileReviewedPayout(db, payments, { payoutId, providerRef: 'tr_…' })`. It has to be a
  transfer to the account that the partner has now. **Did it go to an earlier account of the partner? Then leave the payout as it is,** because the
  money is out, and `releaseUnsentPayout` would give it back to the balance. Call that only when there is no transfer at all.
- `cancelled`: nobody can send them, because the partner has no Stripe account or the balance is too low. The money is in the balance.
- `left`: nothing was changed, so look at them yourself. They were under way without having come off the balance or without a Stripe account of the
  partner, or another amount came off the balance. When you have saved the account, run it again.

Each payout is saved on its own. If it stops halfway, run it again: it returns only the rest. All that it took over are in
`affiliate_payout_transfers`, with `ready` or `unknown` as their `state`.

## Reviewed payout setup

Register `reviewedPayoutsDbSchema` with the host's PostgreSQL database adapter. It composes the existing affiliate and ledger account metadata; registering metadata does not apply migrations. Install the affiliate schema through the host's migration process, then call `migrateReviewedPayoutFunding(db)` as an explicit operator operation when upgrading an existing payout schema. Account-funded consumers additionally apply `pushAccountsSchema(db)` from `@openprim/ledger/accounts`.

The migration preserves existing affiliate payout rows and their source identity. It removes only the obsolete payout-journal foreign key to affiliate-only entry metadata and adds a constraint for exactly one complete funding source. It does not reclassify old balances or assign them guessed currencies. Deploy schema changes before the new runtime.

## Account-funded payout

The host supplies an authenticated owner, a current administrator for approval, and a configured `PayoutProvider`. Given a registered `db`, the public operations are:

```ts
import { openAccount } from '@openprim/ledger/accounts'
import {
  requestReviewedPayout,
  sendReviewedPayout,
  reconcileReviewedPayout,
} from '@openprim/affiliate/payouts'

const account = await db.transaction(tx => openAccount(tx, {
  ownerRef: sellerOwnerRef,
  purpose: 'seller-proceeds',
  currency: settlementCurrency,
  kind: 'cash',
}))
// Actual settled sales credit this account via creditAccount; opening it creates no money.
const request = await requestReviewedPayout(db, {
  payoutId: crypto.randomUUID(),
  funding: { kind: 'account', accountId: account.id, ownerRef: account.ownerRef },
  amountMinor,
  currency: account.currency,
  minimumMinor,
  provider: payoutProvider.provider,
  recipient: payoutRecipient,
})
const submitted = await sendReviewedPayout(db, payoutProvider, {
  payoutId: request.payoutId,
  approval: { kind: 'manual', actorId: authenticatedAdministratorId },
})
// Status recovery only reads the original provider; it never submits another payment.
const current = await reconcileReviewedPayout(db, payoutProvider, {
  payoutId: submitted.payoutId,
})
```

Amounts are bigint minor units and the currency is explicit. Cash/store-credit kind and account purpose are immutable; store-credit cashout is rejected. The example variables are host-provided policy and authenticated data, never untrusted request ownership or administrator flags. Stock, tax, shipping, marketplace fee allocation and seller approval are composed by their own modules.

Genuine affiliate funding uses `{ kind: 'affiliate', ownerId, enrollmentId }` instead. The request and cancellation interfaces require this explicit funding union; they do not accept the pre-amendment top-level owner/enrollment fields. Existing persisted affiliate requests remain valid after migration.

## Outcomes, recovery and errors

`ready` reserves money without sending it. `submitted`, `pending` and `unknown` keep that reservation. Only authoritative `paid` consumes it or definitive `failed` restores it. `cancelReviewedPayout(db, { payoutId, funding })` restores only an unsent request. A freeze/refund before approval blocks submission; a freeze/refund after the payment was committed does not erase the provider's actual result or the account's resulting debt.

An unknown outcome without a reference requires investigation. A server-authorized recovery reference can be passed to reconciliation, but the provider must validate its original amount, currency, recipient and request identity before it is bound. Do not issue another payout to discover whether an earlier one succeeded.

Use `isPayoutError` from `@openprim/billing/payouts`, `isAccountError` from `@openprim/ledger/accounts`, and `isPayoutFundingMigrationError` from the payouts entrypoint. Cross-package error handling uses structural guards, not `instanceof`. Provider errors and returned state must not expose credentials or raw financial payloads in client responses.

## Looking for fraud

`bindReferralOnSignup` checks who signs up through a link, and `processReferralEarn` checks a purchase before it books a commission. Your
app answers what only it knows, and passes its settings:

```ts
import { bindReferralOnSignup } from '@openprim/affiliate'
import type { FraudHostStore } from '@openprim/affiliate/fraud'

const host: FraudHostStore = {
  // Always needed. Say null for what you don't know.
  users: async (ids) => (await findUsers(tx, ids)).map((user) => ({
    id: user.id,
    phoneIndex: user.phoneHash,
    emailIndex: user.canonicalEmail,
    cardFingerprints: user.cards.map((card) => card.fingerprint),
  })),
  userIdsWithEmail: (email) => findUserIdsByCanonicalEmail(tx, email),
}

await bindReferralOnSignup(tx, {
  linkId, refereeUserId: user.id, refereeEmail: user.email, host,
  fraudConfig: { 'email-catchall-domain': { enabled: false } },
})
```

A check is on until `fraudConfig` switches it off. Some of them need one more function from you, and an error names it when it's missing:

| Check | Runs at | Needs |
| --- | --- | --- |
| `email-canonical` | sign-up | `userIdsWithEmail(email)` |
| `email-catchall-domain` | sign-up | `signupsByDomain(domain, hours)` |
| `payment-instrument` | purchase | `userIdsWithCard(fingerprint)` |
| `velocity-conversion` | purchase | `purchasedAt(purchaseId)` and `linkStats(userId, days)` |
| `identity-ring`, `phone-required-earn` | purchase | nothing more |
| `device-fingerprint`, `ip-cluster` | both | nothing more |
| `bot-signup`, `ip-reputation`, `email-disposable`, `phone-linetype` | sign-up | nothing more |

- **Store the address as `canonicalizeEmail` writes it,** or a hash of that. Then `an.na+shop@gmail.com` and `anna@gmail.com` are one person.
- **Call `processReferralEarn` in a transaction of its own, after the payment is saved,** for example in a job. It throws when your app can't answer a
  check. Then the payment stays, and the next try books the commission.
- **Was the order refunded before its commission is booked?** `reverseCommission` finds nothing to take back then. So pass what the buyer has still paid as
  `amountPaidMinor`, and don't call it for an order that is refunded in full.
- **Call `registerFraudAdapters()` once when your server starts.** `processReferralEarn` holds a commission
  when there is nothing to check it with.
- `isSelfReferral(await fraudParties(host, { referrerUserId, refereeUserId }))` says whether two accounts are the same person.

## Verification

The payout tests cover both funding sources, migration, replay, refund and freeze handling, partial results, and unknown outcomes. The root smoke gate exercises the public API against PostgreSQL.

## Required screening for signup incentives

Ordinary `bindReferralOnSignup` preserves its existing signup availability policy.
When an economically significant flow requires completed checks, pass
`requireScreening: true`. A missing/all-disabled evaluator set or failed evaluator
then holds and quarantines the binding instead of silently approving it. Invalid
flag values are rejected before effects, and the chosen requirement is captured
before asynchronous work. Existing real detector outcomes and hard identity checks
still apply. A replay of an already
quarantined referral never clears it merely because the data reader is healthy now.

The existing fraud subpath exposes the corresponding `requireEvaluation: true`
option on `runFraudPipeline`. EARN remains fail-closed regardless of that option.
A synthesized error hold cannot be downgraded by a failed adapter's configured
pass cap. Persistence failure is an error, not permission to proceed. There is no
new fraud registry or substitute evaluator. Both flags are trusted server policy,
not client-controlled request fields.

Required screening is only one condition of a welcome incentive. The consuming
welcome capability must still verify the recorded new-account event, protected
attribution, customer/referrer identity, original quarantine, exact recipient and
one-time grant. No coupon or credit is issued by this option itself.

## Atomic reviewed payout linkage

The payouts entrypoint also exposes `requestReviewedPayoutInTransaction` and
`cancelReviewedPayoutInTransaction` for an actual caller-owned `@openprim/db` transaction.
Use those when payout/reservation and seller linkage must commit together; a failed outer
write rolls both back. The existing database-level request/cancel functions delegate to
the same implementation. No provider submission takes place in these operations.

`getReviewedPayout(db, funding, payoutId)` returns only the exact original funding source.
`sendReviewedPayout` optionally accepts a fourth `{ check(tx, payout) }` argument for a
trusted SQL-only source preflight. It runs under the original funding and payout locks,
before the existing funds check and single-winner send claim. It must not call providers
or acquire upstream order/customer locks in reverse order. An unapplied refund in the
real business source must block submission even while a queued account projection is stale.
A failure leaves the ready request and reservation intact. Already committed/terminal
recovery does not run the preflight again or cause another provider submission.
