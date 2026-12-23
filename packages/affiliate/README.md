# Affiliate programs and reviewed payouts

More on the package page: [openprim.net/packages/affiliate](https://openprim.net/packages/affiliate)

This package provides attribution, commission/accrual and fraud capabilities over [`@openprim/ledger`](https://www.npmjs.com/package/@openprim/ledger). The optional `@openprim/affiliate/payouts` entrypoint also supplies the shared reviewed outgoing-payout lifecycle. A seller account is a real monetary account, not a fabricated affiliate enrollment.

## Membership, program links and visitor attribution

The opt-in `@openprim/affiliate/programs` entrypoint supplies enrollment/consent history, owner-scoped links and server-timed click receipts. Register `programsDbSchema`, create the affiliate tables with `pushSchema(db)` from `@openprim/affiliate`, then run `pushProgramsSchema(db)` to add the capability metadata/tables. Legacy links remain unassigned to a program; they are not silently reinterpreted.

```ts
import { enrollAffiliate, createProgramLink, recordProgramClick,
  resolveProgramAttribution } from '@openprim/affiliate/programs'

const enrollment = await db.transaction(tx => enrollAffiliate(tx, authenticatedActor, {
  accepted: true,
  termsVersion: configuredTermsVersion,
}))
const link = await db.transaction(tx => createProgramLink(tx, authenticatedActor, {
  operationId: stableCreateRequestId,
  programKey: configuredProgramKey,
  kind: configuredProgramKind,
  targetPath: approvedRelativeDestination,
}))
const click = await db.transaction(tx => recordProgramClick(tx, {
  code: observedLinkCode,
  visitorRef: establishedVisitorSession,
  operationId: stableClickRequestId,
  windowSeconds: configuredAttributionWindow,
  security: observedSecurityContextWithExplicitConfiguration,
}))
const attribution = click.accepted
  ? await db.transaction(tx => resolveProgramAttribution(tx, {
      receiptId: click.receiptId,
      visitorRef: establishedVisitorSession,
      programKey: configuredProgramKey,
      model: configuredAttributionModel,
    }))
  : null
```

Authentication, server program configuration, visitor-session integrity, cookie consent/flags and durable rate limiting belong to the host's existing mechanisms. Do not pass untrusted owner/admin identity or policy directly from request JSON. Store the opaque receipt in the protected visitor cookie, not a caller-authored link/timestamp tuple. Only a matching visitor can select attribution, and same-operation replay never renews the receipt's original expiry. The existing security pipeline adds stuffing/traffic checks; its process-local burst guard is not a distributed rate-limit guarantee.

`getAffiliateEnrollment`, `setAffiliateEnrollmentStatus`, `setProgramLinkActive` and `listProgramLinks` expose the corresponding owner/admin lifecycle. Link pagination uses a stable date/ID cursor. Re-enrollment returns the actual suspended/revoked state, and repeated older terms acceptance cannot replace the current consent version. Customer-referral links do not require affiliate membership. Membership does not imply payment-provider verification.

Persist the selected attribution snapshot atomically before payment commitment. It is not proof of a settled purchase and does not itself authorize a reward. Later reward processing must use that saved snapshot and the verified purchase facts, never select a different beneficiary from fresh traffic when a delayed webhook arrives. `ProgramError` and `isProgramError` carry bounded typed failures without raw provider, visitor or HTTP context. Native public-export proof lives in `tools/programs-smoke.mjs`; current actual verification status remains in the project plan.

## Refunds, spending and corrections

You booked a commission with `accrueCommission`. These calls change it later. Each runs in your transaction, and counts once when you
repeat it:

```ts
import { adjustBalance, reverseCommission, spendBalance } from '@openprim/affiliate'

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
- Does an order fail that was paid with `spendBalance`? Give the money back with `adjustBalance`, once per order through its `key`, and use
  a new `purchaseId` for the next order.
- What you add with `adjustBalance` can be spent, but not paid out.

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

## Verification

The payout tests cover both funding sources, migration, replay, refund and freeze handling, partial results, and unknown outcomes. The root smoke gate exercises the public API against PostgreSQL.

## Verified purchase conversions

`@openprim/affiliate/conversions` composes the existing program attribution and ledger accounts into a purchase-reward lifecycle. Install the programs and account schemas first, register the exported `programConversionsSchema`, and run `pushProgramConversionsSchema` through the host's explicit migration process. This capability does not invent a balance, charge a payment, or send a payout.

```ts
import { freezeProgramConversion, reconcileProgramConversion,
  type ProgramPurchaseReader, type ProgramFraudHostStore,
} from '@openprim/affiliate/conversions'

// source implements ProgramPurchaseReader over the host's authoritative SQL data.
// It locks the buyer identity and original checkout, and reads real payment/refund evidence.
const frozen = await db.transaction(tx => freezeProgramConversion(tx, {
  source,
  commission: configuredCommissionPolicy,
}, {
  checkoutId,
  buyerUserId: authenticatedBuyerId,
  receiptId: protectedVisitorCookieReceipt,
  visitorRef: establishedVisitorSession,
  policy: configuredImmutableProgramPolicy,
}))

// Commit checkout/payment intent in its own module, call the provider outside a transaction,
// and persist a verified outcome. A later outbox/job reconciles the original conversion.
const current = await db.transaction(tx => reconcileProgramConversion(tx, {
  source,
  fraudHost: activeTx => makeFraudDataReader(activeTx),
}, {
  conversionId: frozen.id,
  checkoutId: frozen.checkoutId,
  buyerUserId: authenticatedBuyerId,
}))
```

These variables are trusted server composition and authenticated identities, not copied payment-success, owner, budget or administrator flags from request JSON. `ProgramPurchaseReader<S>` returns an immutable original merchandise and program-funding allocation plus cumulative verified refunds. Its purchase/payment references come from real source records. First-purchase eligibility is null while an older payment is unresolved; the module waits rather than granting another first-order reward. The concrete source adapter must prove both its source locks and conservation across all programs, seller proceeds, tax and other funded amounts.

Freeze runs only before payment. It saves the original visitor-bound attribution, program version, per-line reward amounts and source identity. Even a no-attribution outcome is durable: a cookie acquired later cannot attach a new beneficiary to an already-paid purchase. Replays do not rerun the current commission resolver or extend attribution windows. Existing-customer affiliate purchases use genuine conversion evidence, not invented signup-referral rows.

Reconciliation requires verified paid evidence. It enforces per-buyer program limits, self-referral/self-vendor exclusions, membership eligibility and the existing real EARN fraud evaluators before creating a credit. `ProgramFraudHostStore` extends the existing host data reader with observed user visitor references; it supplies data, not a host-authored pass verdict. Missing configuration or no enabled evaluators holds the reward. An explicit empty configuration uses the existing registered defaults. Hold/block states remain visible without creating a zero-value earning; clearing a false positive can process the same original conversion without another quota slot.

Account purpose, kind and currency are fixed policy. Store credit cannot become cash. Maturity and withdrawal are separate: a configured confirmation anchor requires the actual authorizing confirmation event, not a delivery proxy. The existing account module owns earning, maturation, authorization and payout readiness. Unknown or malformed source data never authorizes value.

Refund projection uses each original line's cumulative refunded net, rounding once from its original reward. A refund observed before first credit reduces that original credit; later reversals cannot exceed the value actually credited. Repeated events do not repeat journal entries. The account engine handles pending, matured and already-spent amounts, including carried debt. Suspension or account freeze does not obstruct correction of an existing obligation.

`getProgramConversion` permits the authenticated buyer, beneficiary or administrator. Beneficiary lists are owner-scoped; service reconciliation selectors return bounded source identities for the existing job system and are not public endpoints. Buyers and beneficiaries see `FRAUD_HOLD` for every reward that a fraud check holds, and no `signalCodes`; administrators see which signals fired and how they were judged. Nobody gets phone/card/device evidence or raw exceptions. Handle `isProgramConversionError`, existing account guards and transaction guards structurally. Propagate a failed mutation out of its transaction callback; catching a rejected nested operation does not make the outer transaction committable.

Co-located behavior tests and `tools/conversions-smoke.mjs` exercise the contract, including independent native PostgreSQL source/account contention. Those tests do not establish a deployed marketplace or a live tax/payment provider integration. Signup/welcome incentives and complete checkout are separate compositions tracked in the program plan.

## Required screening for signup incentives

Ordinary `bindReferralOnSignup` preserves its existing signup availability policy.
When an economically significant flow requires completed checks, pass
`requireScreening: true`. A missing/all-disabled evaluator set or failed evaluator
then holds and quarantines the binding instead of silently approving it. Invalid
flag values are rejected before effects, and the chosen requirement is captured
before asynchronous work. Existing real detector outcomes and hard identity checks
still apply. Missing settings remain an explicit error. A replay of an already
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

## Signup welcome grants

`@openprim/affiliate/welcome` composes the existing signup binder, required screening and promotion lifecycle. Install the owned prerequisite schemas, include `welcomeDbSchema` in the host's combined schema, then apply `pushWelcomeSchema`. Promotions is an optional sibling dependency of this capability, not a requirement of the ordinary attribution or commission imports.

```ts
const grant = await db.transaction(tx => issueReferralWelcome(tx, {
  source: registrationSource,
  fraudHost: activeTx => makeFraudDataReader(activeTx),
}, authenticatedActor, {
  userId: authenticatedActor.userId,
  policy: configuredWelcomePolicy,
}))
```

`registrationSource` locks the real account and registration event, returning its original signup time and protected visitor/receipt, plus actual current profile facts for screening. It must not construct new-account or receipt evidence from client JSON. Capture the signup proof durably with the account event and process it through the existing outbox/jobs system. The module does not swallow failures or make account registration depend on successful gift delivery.

Issuance requires the caller to be the customer or an explicitly authenticated administrator before reading source data. It returns the same original grant on retry, including an exclusion or a held decision. The customer receives a fixed, currency-explicit promotion restricted to their first purchase, with one permitted use, an original signup-anchored expiry and a sealed economic policy. The promotion module owns actual eligibility, quota reservation, payment commitment and redemption. An unavailable required fraud check holds the grant; it does not grant a coupon.

`bindingState` and `incentiveState` are distinct. An original held referral can be accepted after screening recovers even if the gift has already expired, but no review can extend the gift or mint another one. `reviewReferralWelcome` requires an administrator, revalidates the captured parties and current screening, and records an immutable operation outcome. An administrator retry cannot waive an active self-referral or fraud failure. Historical operation replay returns its own saved result, not a later review's result.

`getReferralWelcome` reveals the coupon only to its customer or an administrator; the referrer does not receive another customer's incentive code. Public errors use `isReferralWelcomeError` and retain existing structural transaction, settings and promotion errors. Profile data and raw visitor tokens are not included in grant/review output. All effects are SQL in one active transaction; any attachment or final-record failure aborts the coupon, recipient and grant together.

The signup-to-first-purchase attribution bridge is separate tracked work. Do not infer it exists merely because a grant is issued, and do not duplicate it or an earning engine in a host route.

### Durable signup attribution at purchase

`freezeSignupReferralConversion(tx, deps, actor, { checkoutId, buyerUserId, programKey })`
is the welcome acquisition route for a customer's previously captured signup grant. It
uses the original saved referral and reward policy without requiring a browser cookie.
The same original conversion engine validates the authoritative purchase, freezes its
line rewards and reconciles actual payment/refund evidence into existing ledger accounts.
The separate authenticated caller must be the buyer or an administrator.

A held grant cannot earn until the original binding is legitimately cleared; a rejected
binding cannot earn. Gift expiry is independent from the original referrer earning window.
Existing credits still receive refund corrections after a later quarantine. Receipt-only
conversion installations continue to operate without welcome tables. A checkout/program
cannot mint once from each route: incompatible receipt and signup identities conflict.
The legacy settlement hook returns `MANAGED_PROGRAM` for a program-owned signup instead
of creating a second old-wallet earning. It retains its original behavior for legacy links.

### Cookie-independent signup referral purchases

`affiliate/welcome` exports `freezeSignupReferralConversion(tx, dependencies, actor, input)`.
Pass the authenticated buyer or administrator separately from `{ checkoutId, buyerUserId,
programKey }`. The operation acquires the original saved signup grant and real referral,
not a current browser cookie or a host-authored attribution verdict. The same conversion
engine freezes the original price/reward policy and later reconciles verified payments.

Do not call both receipt and signup acquisition for one checkout/program: their distinct
request identities deliberately conflict, preventing two rewards for one purchase.
A held signup can freeze original evidence but cannot earn until the genuine review clears;
gift expiry does not independently erase an eligible referral. Existing credited rewards
still receive their original-credit refund corrections after later quarantine.

Conversion schema upgrades add nullable signup identity without modifying original receipt
hashes or credits. Receipt-only consumers need no welcome tables or promotion runtime.
The old `processReferralEarn` explicitly returns `MANAGED_PROGRAM` for a program-managed
referral, preventing a leftover legacy settlement hook from minting another wallet credit.
The host must still use the authoritative source lock contract and persist registration,
payment and refund proof; this operation is not permission to trust client-supplied facts.

### Atomic reviewed payout linkage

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
