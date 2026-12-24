# Commerce marketplace

For a shop with several sellers: they apply, you approve them, and each one gets their part of the order. The buyer pays once for the whole cart, your commission comes off, and payouts go to the sellers' Stripe accounts.

More on the package page: [openprim.net/packages/commerce-marketplace](https://openprim.net/packages/commerce-marketplace)

```sh
npm install @openprim/commerce-marketplace @openprim/db @openprim/util drizzle-orm
```

**Who may do what.** Every call takes what your sign-in returns, `{ userId, capabilities }`. `orders.manage` is for purchases and parcels,
`vendors.manage` for sellers, their products, money and invoices, and `affiliate.manage` for partner programs. Your webhooks and timers
pass `system` from `@openprim/util/actor`, except where the ID of the person who decided is saved.

## Purchases

`@openprim/commerce-marketplace/purchase` sells products of several sellers in one order. A shop with one seller doesn't need it:
`@openprim/commerce-checkout` is much smaller.

npm brings the packages that this needs along as optional ones, so don't install with `--omit=optional`. Apply their
migrations before `pushPurchaseSchema`. Register the exported `purchaseDbSchema` with the database adapter.
`preparePurchase` takes an authenticated actor, item quantities, service selections and
optional promotion/credit request. Visitor attribution arrives separately from trusted
middleware. SQL-only customer and vendor adapters return real locked identities and service
configuration. The tax adapter supplies explicit applicable rate/collector evidence. No
client price, commission, paid flag or inferred country/provider establishes authority.
Test tax policies are fixtures, not international tax-compliance declarations.

Preparation commits one original, expiring promise with real stock and promotion holds,
original account principal and a financed order. Its immutable source snapshot is verified
before subsequent mutations. Replays retain original prices, owners and attribution after
catalog/configuration/cookie changes. Eligibility is checked before first commitment,
never used to abandon a genuine payment already in flight.

Pass your payment providers as `payments: [payments]` of `PurchaseComposition`. Then `preparePurchase` makes no order when the provider
of the market can never take the amount, such as 5.001 KWD at Stripe. You get `PURCHASE_UNAVAILABLE` with the field `externalMinor`.
Before `requestOrderRefund`, call `payments.checkAmount?.(amount, currency)` yourself, because that call doesn't know your provider.

`claimPurchaseCharge` is single-winner. Submit its provider request outside the transaction;
never retry submission merely because the result is unknown. Preserve actual provider facts
and call `recordPurchaseOutcome` with the original verified identity, amount and currency.
Unknown outcomes retain stock, promotion and credit commitments. A ready purchase may
be cancelled by its buyer. A committed purchase may be cancelled only from definitive
provider evidence, or explicit account mode when no external tender exists.

Settlement consumes original funding and holds, creates actual manual shipments,
and records an event in the `outbox` table of `@openprim/jobs` atomically. Give `PURCHASE_CHANGED_EVENT`
a handler in `createJobs({ …, outbox: true })`, with `purchaseChangedEventSchema`. Without `outbox: true` nothing takes the events from there. You need
both tables, from `pushSchema` of `@openprim/jobs` and of `@openprim/jobs/outbox`. The handler invokes
`reconcilePurchasePrograms` and the marketplace's separately owned seller reconciliation.
Provider adapters and job delivery remain host integrations, not fake payment or earning
implementations inside routes.

For checkout-attached refunds use `recordPurchaseRefundOutcome`; for manual delivery/pickup
commands use `advancePurchaseShipment`. These thin wrappers acquire shared customer and
purchase locks before calling the existing owner and publishing its real source event in
the same transaction. Do not take a raw order/refund/shipment lock first and then acquire
the customer's lock in an event callback. `queuePurchaseReconciliation` verifies actual
paid/refund/shipment evidence and reuses the original order step/outbox record on replay. It refuses a refund or parcel of another
purchase. In your handler, use the `purchaseId`: the calls read the order, its refunds and its parcels themselves.

Buyer/admin views omit account targets and provider secrets. Seller shipment permissions
remain in fulfillment; a seller cannot read the buyer's complete purchase through this
entrypoint. Client secrets and provider redirects require an authenticated provider adapter
read; they are never stored in the public purchase view or event payload.

Program rewards use original configured budgets, receipt/signup promises and exact executed
finance refunds. Buyer-confirmed delivery or validated pickup is the configured withdrawal
proof, not a seller's delivery claim. Credit refunds restore principal, not another earning.
Money refunds do not implicitly restock physical quantities. The complete application must
still implement actual identity, provider, seller-account and event-consumer adapters and
pass runtime/browser acceptance.

### When the answer of `preparePurchase` is lost

`getBuyerPurchaseByOperation(q, actor, operationId)` on `/purchase` reads the original
buyer-scoped preparation without creating an order or contacting its provider. Keep the
original operation before requesting preparation. When its reply is lost, read using the
same authenticated buyer and operation instead of generating a replacement key. The result
is the existing validated PurchaseView, or null if that buyer has no matching source.
Administrator roles do not broaden this buyer-only read. Ready, committed and terminal
sources remain their actual states; reading one cannot authorize a second charge.

### Stock that waits for a payment

`@openprim/commerce-marketplace/commitments` ties a hold from `reserve` to a payment, and `/purchase` uses it for you.
`commitStockReservation` runs in the transaction that starts the payment. From then on the hold doesn't expire, and only
`reconcileStockReservation` ends it: a paid order takes the stock, and a cancelled one frees it. Both ask your `StockCommitmentReader`,
which locks the order and says how it is. As long as nobody knows how the payment ended, the stock stays held.

### Delivery that the buyer confirms, and pickup

`@openprim/commerce-marketplace/manual` has `createManualShipment`, `getManualShipment`, `advanceManualShipment` and
`issuePickupProof`, and `/purchase` creates the shipments for you. A delivery is sent, reported as delivered and then confirmed by the
buyer. For a pickup the buyer shows a proof that works once and runs out. A report alone releases no money to the seller, and a
cancelled shipment refunds nothing. Sellers use the calls of `/fulfillment`, which take the seller from the signed-in user. Run
`pushManualSchema` after the tables of commerce-orders and commerce-fulfillment.

### Purchases that nobody pays

A purchase that is `ready` keeps its promotion code and the buyer's credit until somebody cancels it, also after `expiresAt`. Only the
code comes back earlier, when the same buyer starts another purchase after that time. So run a timer: `listPurchasesForReconciliation`
returns the open ones, and for each one that is `ready` and too old, call
`cancelReadyPurchase(tx, purchaseDeps, system, purchase.purchaseId)`.

### PayPal

Set the market's `provider` to `'paypal'`, and charge with the `request` that `claimPurchaseCharge` returns. Save the purchase's ID with
PayPal's order ID in a table of your own. While the purchase is `committed` or `unknown`, call `captureOrder` from the return page, the
webhook and your timer, and save its result:

```ts
import { recordPaypalPurchase } from '@openprim/commerce-marketplace/paypal'

const purchase = await recordPaypalPurchase({ db, purchaseDeps }, purchaseId, result)
```

`purchaseDeps` is what `preparePurchase` gets. Pass `null` as the result after an error that `isChargeFailedError` recognizes, and when
nobody approved the payment for a day. That cancels the purchase and frees its stock. A PayPal payment is recorded as `unknown` until
the money is there, never as `pending`.

For a cancelled purchase, call `readCapture` instead of `captureOrder`. It tells you whether money came, and takes none. Refund a paid
purchase with its `providerRef`, PayPal's ID for the payment. When you sent money back at PayPal's own site, record it with
`requestOrderRefund`, `claimOrderRefundDispatch` and `recordPurchaseRefundOutcome`, with PayPal's ID for the refund.

### Payments that fail days later

A bank debit can fail days after the buyer was done. Call `recordPurchaseOutcome` with
`{ kind: 'cancelled', source: 'provider', provider: 'stripe', code: 'PAYMENT_FAILED' }` then. That gives back the stock, the promotion
code and the credit.

### Refunds that the bank sends back

A refund can fail weeks after it succeeded, for example when the buyer's bank account is closed. You have the money again then, and the
buyer still waits for it. Subscribe your Stripe webhook to `refund.failed`:

```ts
import { confirmRefundFailed } from '@openprim/billing'
import { recordPurchaseRefundOutcome } from '@openprim/commerce-marketplace/purchase'
import { dbLedger } from '@openprim/ledger'

// In the `dispatch` of your webhook. `event.requestKey` is the `refundKey` that you sent: it tells you which refund of which purchase it is.
if (event.kind === 'refund_failed') {
  await db.transaction(async (tx) => {
    await recordPurchaseRefundOutcome(tx, purchaseDeps, purchaseId, refundId,
      { kind: 'definite_failure', provider: 'stripe', providerRef: event.providerRef, code: 'SENT_BACK' })
    await confirmRefundFailed(event.refundKey, event, { ledger: dbLedger(tx) })
  })
}
```

Both calls together book the money back once, in any order of the messages. The refund is `failed`, and its items can be refunded again.

- **Pay the buyer in another way.** Call `requestOrderRefund` and `claimOrderRefundDispatch` again, and record it as `refunded` with the ID
  of the new payment, such as a bank transfer. `provider` stays the one of the purchase.
- **Sellers and partners:** what the refund took back from them stays taken back, because you still owe the buyer the money. The new refund
  takes nothing a second time.
- **A credit note that you issued stays issued.** Don't prepare another one for the new refund.
- **A purchase that was paid partly with credit** is refused with `ORDER_FINANCE_CONFLICT`. The buyer has the credit back already. The refund
  stays as it is: leave out the first call, book the money back with the second, pay the buyer that part, and book it with `confirmRefund`
  under a key of your own.

## Seller configuration and original settlement sources

The optional `@openprim/commerce-marketplace/settlement` entrypoint provides
`applyVendor`, owner/admin profile reads, `configureVendorShipping`, `configureVendorTerms`,
`reviewVendor` and `createMarketplaceVendorReader`. Install the owning marketplace schema
and run `pushMarketplaceSettlementSchema` through the host migration process. The reader
returns real locked vendor configuration for `/purchase`; it is not a
caller-supplied approval flag or another shipping/tax calculator.

Authenticated user identity determines the seller. Raw actor.vendorId, ownership fields,
approval, fees and payout settings in browser input cannot select another vendor or change
administrative terms. Pending sellers can configure native shipping services and a real
origin address. Actual administrators version currency-specific hold/withdrawal rules and
fees, then review complete applications. New terms affect future purchases only; replays
return their original version or audit result without rolling the current pointer backward.
Suspension freezes linked seller cash accounts atomically; a failed audit write rolls both
changes back. Existing genuine obligations can still reconcile through their account owner.

Checkout's `readPurchaseSettlementSource` supplies the original seller owner/policy IDs,
exact financed vendor allocations, executed cumulative refunds and that seller's actual
buyer confirmation. A delivered report is not authorization to withdraw. Sources without
an original policy retain null rather than adopting today's terms retroactively. This
service reader must remain behind authenticated internal orchestration, not a public route.

These profile/source operations do not themselves create earnings or send payouts. The
separate earning/destination/payout portion of this same capability is tracked by the
marketplace program. No affiliate enrollment or private seller balance is fabricated.

### Original earnings and verified destinations

The optional settlement entrypoint exposes `reconcileMarketplaceEarnings`. Its service caller supplies the actual checkout composition and purchase ID, not a proposed seller amount. The module reads original financed seller components, immutable terms, actual paid receipt and buyer-confirmation proof. It credits and reverses the existing cash account with original per-item amounts; current fees never reprice history. Refunds after spending use the native carried-debt mechanism. A suspended seller's genuine late obligation is recorded into a frozen account, not discarded or silently unfrozen.

`getVendorBalances`, `listVendorEarnings` and `matureVendorAccount` derive ownership from the authenticated user. Balance values come directly from the existing account module; account status and native payout readiness control spending. No purpose/currency alias makes referral credit or another seller's funds available. Old sources missing a captured terms version must be explicitly resolved, not assigned today's policy.

Provider integration calls `recordVerifiedVendorDestination` only after obtaining actual owner/currency verification. The returned routing ID is not a bank credential. New versions change future selection only. Owner requests use `requestVendorPayout` and cancellation; real admin/service operators use `sendVendorPayout` and `reconcileVendorPayout`. Native reviewed payout operations own reservation, submission, uncertain outcomes and restoration. A repeated or unknown submission never triggers another provider call. Read-only provider reconciliation must establish the original transfer identity before settling it.

Before submission, a mandatory account-locked source check compares credited seller items with actual committed refund totals and original native credits. An unapplied refund blocks sending even while the older balance appears sufficient. The check does not acquire upstream purchase/customer locks and cannot be replaced with an app-supplied pass callback. A later refund remains a genuine obligation handled through the same original-credit engine.

Register seller reconciliation as an actual handler of the existing purchase-changed event, with durable retries independent of the referral handler. Direct source/event exceptions are errors, not skipped payouts or empty success responses. A completed profile page or a native transfer fixture alone is not a live-provider or deployed marketplace acceptance.

## Actual-source invoice documents

`@openprim/commerce-marketplace/documents` composes issuer connections and original
purchase/refund documents without moving invoice claims, credentials or VAT algorithms into
a route. Configure an explicit marketplace key and per-currency legal issuer policy. Seller
connections are scoped to the vendor owned by the authenticated user; platform connections
require a real administrator. Credential verification/encryption stays in invoicing.

Use `prepareMarketplacePurchase` for invoice-mandatory checkout. It calls the ordinary
purchase owner and freezes invoice issuer, language, buyer party and exact finance source in
that same transaction. Missing issuer/party or an unrepresentable original tax amount rolls
back the stock/promotion/credit/order claims. Later configuration, credential selection or
buyer profile changes do not rewrite the original promise. A paid purchase created outside
this wrapper cannot be retroactively assigned a current invoice plan.

`MARKETPLACE_DOCUMENT_UNCONFIGURED` says that something is missing. Its `field` says what, and its message has the details for your log:
`policy` is a rule that your own settings don't have, `issuer` is a seller without a fitting invoice account, `buyerParty` is a buyer without
a name, `purchase` was made without this wrapper, and `saleDocument` is an invoice that has to be issued before its credit note.

On actual paid events call `prepareMarketplaceSaleDocuments`; on an executed finance refund
call `prepareMarketplaceRefundDocuments` with its real purchase/refund identities. Invoice
gross is the buyer's original merchandise/service value, not the seller's net payout. Cash
and store credit remain distinct payment evidence. The generic invoice owner enforces
original credit-note principal. A refund tax delta that cannot be represented exactly is a
typed operational failure, never a made-up zero-tax line or a reason to deny a genuine refund.

Issue/reconcile through the administrator/service wrappers outside any enclosing SQL
transaction. They verify original source and then delegate to the existing issuer-bound
protocol. Unknown provider responses retain their claim. Reconciliation uses the original
provider's read-only adapter; no implicit create retry or credential rotation is performed.
The host runs these functions as jobs of their own, separately from reward/seller
handlers and retains unresolved document failures for operator attention.

Buyer, original seller and administrator reads filter visibility in SQL. Returned document
views omit private party details, generic owner namespaces, request hashes and credentials.
Use the exported combined schema, public prerequisite migrations and bounded typed APIs;
no app-private ledger, invoice queue, VAT engine or provider retry loop is needed.

Native tests use explicitly synthetic configured EUR/de policies and a receipt-backed test
provider. They prove source/owner/replay mechanics, not legal compliance or live provider
coverage. Production issuer responsibility, taxes and provider credentials must be supplied
and verified for the actual configured market.

## Public seller-aware catalog

`@openprim/commerce-marketplace/catalog` exposes `listPublicMarketplaceProducts`
and `getPublicMarketplaceProduct`. Pass explicit currency and price mode; browsing never
infers locale, tax treatment or a current-market default. Queries include only approved
sellers, publicly available products and active variants with that exact price. The returned
native Product shape includes only matching prices; seller data contains ID/name, never
owner identity, fee rates or balances. Stock availability remains an actual checkout check.

List calls require a bounded limit and use an optional UUID cursor in ascending product-ID
order. Carry the same filters across pages. Optional query text is a literal case-insensitive
title substring, not a wildcard/SQL expression. Hidden and absent product IDs are equally null.
The operation reuses native catalog batch hydration rather than duplicating a catalog engine.
A listing snapshot is not permission to charge: the existing purchase operation still locks
and validates its actual seller/catalog/price/stock source before authorizing payment.

### Original seller-payout review

The existing `/settlement` entrypoint exposes `getVendorPayoutForReview(q, actor, payoutId)`
and `listVendorPayoutsForReview(q, actor, {limit, cursor?, vendorId?, state?})`. These require
the permission `vendors.manage` and reuse the original verified payout
projection. The normal seller-owned getters are unchanged and do not broaden for an admin.
The list filters before pagination; it neither reserves funds nor calls a payout provider.

`sendVendorPayout` optionally accepts the existing `ReviewedPayoutPreflight` callback last.
The callback is captured before awaiting and runs after the original seller/source check,
inside the native ready-state claim. A host can recheck current account/recipient policy
without moving funds itself. Throwing aborts that claim before any external submission.
Default behavior and later read-only reconciliation remain unchanged.

## Partner programs

These programs belong to `/purchase`. A shop that uses the main checkout takes `@openprim/affiliate`.

### Membership, program links and visitor attribution

The opt-in `@openprim/commerce-marketplace/programs` entrypoint supplies enrollment/consent history, owner-scoped links and server-timed click receipts. Register `programsDbSchema`, create the affiliate tables with `pushSchema(db)` from `@openprim/affiliate`, then run `pushProgramsSchema(db)` to add the capability metadata/tables. Legacy links remain unassigned to a program; they are not silently reinterpreted.

```ts
import { enrollAffiliate, createProgramLink, recordProgramClick,
  resolveProgramAttribution } from '@openprim/commerce-marketplace/programs'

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

`getAffiliateEnrollment`, `setAffiliateEnrollmentStatus`, `setProgramLinkActive` and `listProgramLinks` expose the corresponding owner/admin lifecycle. A link that somebody with `affiliate.manage` switched off stays off until somebody with that permission switches it on; its owner gets `PROGRAM_FORBIDDEN`. Pass `nextCursor` as `cursor` for the next page of links. Re-enrollment returns the actual suspended/revoked state, and repeated older terms acceptance cannot replace the current consent version. Customer-referral links do not require affiliate membership. Membership does not imply payment-provider verification.

Persist the selected attribution snapshot atomically before payment commitment. It is not proof of a settled purchase and does not itself authorize a reward. Later reward processing must use that saved snapshot and the verified purchase facts, never select a different beneficiary from fresh traffic when a delayed webhook arrives. `ProgramError` and `isProgramError` carry bounded typed failures without raw provider, visitor or HTTP context. Native public-export proof lives in `tools/programs-smoke.mjs`; current actual verification status remains in the project plan.

### Verified purchase conversions

`@openprim/commerce-marketplace/conversions` composes the existing program attribution and ledger accounts into a purchase-reward lifecycle. Install the programs and account schemas first, register the exported `programConversionsSchema`, and run `pushProgramConversionsSchema` through the host's explicit migration process. This capability does not invent a balance, charge a payment, or send a payout.

```ts
import { freezeProgramConversion, reconcileProgramConversion,
  type ProgramPurchaseReader, type ProgramFraudHostStore,
} from '@openprim/commerce-marketplace/conversions'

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
  fraudConfig: {},
}, {
  conversionId: frozen.id,
  checkoutId: frozen.checkoutId,
  buyerUserId: authenticatedBuyerId,
}))
```

These variables are trusted server composition and authenticated identities, not copied payment-success, owner, budget or administrator flags from request JSON. `ProgramPurchaseReader<S>` returns an immutable original merchandise and program-funding allocation plus cumulative verified refunds. Its purchase/payment references come from real source records. First-purchase eligibility is null while an older payment is unresolved; the module waits rather than granting another first-order reward. The concrete source adapter must prove both its source locks and conservation across all programs, seller proceeds, tax and other funded amounts.

Freeze runs only before payment. It saves the original visitor-bound attribution, program version, per-line reward amounts and source identity. Even a no-attribution outcome is durable: a cookie acquired later cannot attach a new beneficiary to an already-paid purchase. Replays do not rerun the current commission resolver or extend attribution windows. Existing-customer affiliate purchases use genuine conversion evidence, not invented signup-referral rows.

Reconciliation requires verified paid evidence. It enforces per-buyer program limits, self-referral/self-vendor exclusions, membership eligibility and the existing real EARN fraud evaluators before creating a credit. `ProgramFraudHostStore` is the `FraudHostStore` of [`@openprim/affiliate`](../affiliate/README.md#looking-for-fraud), and its `users` also give `visitorRef`, the browser each of them came with. It supplies data, not a verdict. With `fraudConfig: {}` all checks are on, and with all of them off the reward is held. Hold/block states remain visible without creating a zero-value earning; clearing a false positive can process the same original conversion without another quota slot.

Account purpose, kind and currency are fixed policy. Store credit cannot become cash. Maturity and withdrawal are separate: a configured confirmation anchor requires the actual authorizing confirmation event, not a delivery proxy. The existing account module owns earning, maturation, authorization and payout readiness. Unknown or malformed source data never authorizes value.

Refund projection uses each original line's cumulative refunded net, rounding once from its original reward. A refund observed before first credit reduces that original credit; later reversals cannot exceed the value actually credited. Repeated events do not repeat journal entries. The account engine handles pending, matured and already-spent amounts, including carried debt. Suspension or account freeze does not obstruct correction of an existing obligation.

`getProgramConversion` permits the authenticated buyer, beneficiary or administrator. The buyer sees how a reward stands, without the partner's ID, the amounts, `accountId` and `creditId`; so do `getPurchaseProgramResults` and `freezeSignupReferralConversion`. Beneficiary lists are owner-scoped; service reconciliation selectors return bounded source identities for the existing job system and are not public endpoints. Buyers and beneficiaries see `FRAUD_HOLD` for every reward that a fraud check holds, and no `signalCodes`; administrators see which signals fired and how they were judged. Nobody gets phone/card/device evidence or raw exceptions. Handle `isProgramConversionError`, existing account guards and transaction guards structurally. Propagate a failed mutation out of its transaction callback; catching a rejected nested operation does not make the outer transaction committable.

Co-located behavior tests and `tools/conversions-smoke.mjs` exercise the contract, including independent native PostgreSQL source/account contention. Those tests do not establish a deployed marketplace or a live tax/payment provider integration. Signup/welcome incentives and complete checkout are separate compositions tracked in the program plan.

### Signup welcome grants

`@openprim/commerce-marketplace/welcome` composes the existing signup binder, required screening and promotion lifecycle. Install the owned prerequisite schemas, include `welcomeDbSchema` in the host's combined schema, then apply `pushWelcomeSchema`. Promotions is an optional sibling dependency of this capability, not a requirement of the ordinary attribution or commission imports.

```ts
const grant = await db.transaction(tx => issueReferralWelcome(tx, {
  source: registrationSource,
  fraudHost: activeTx => makeFraudDataReader(activeTx),
  fraudConfig: {},
}, authenticatedActor, {
  userId: authenticatedActor.userId,
  policy: configuredWelcomePolicy,
}))
```

`registrationSource` locks the real account and registration event, returning its original signup time and protected visitor/receipt, plus actual current profile facts for screening. It must not construct new-account or receipt evidence from client JSON. Capture the signup proof durably with the account event and process it through the existing outbox/jobs system. The module does not swallow failures or make account registration depend on successful gift delivery.

Issuance requires the caller to be the customer or an explicitly authenticated administrator before reading source data. It returns the same original grant on retry, including an exclusion or a held decision. The customer receives a fixed, currency-explicit promotion restricted to their first purchase, with one permitted use, an original signup-anchored expiry and a sealed economic policy. The promotion module owns actual eligibility, quota reservation, payment commitment and redemption. An unavailable required fraud check holds the grant; it does not grant a coupon.

`bindingState` and `incentiveState` are distinct. An original held referral can be accepted after screening recovers even if the gift has already expired, but no review can extend the gift or mint another one. `reviewReferralWelcome` requires an administrator, revalidates the captured parties and current screening, and records an immutable operation outcome. An administrator retry cannot waive an active self-referral or fraud failure. Historical operation replay returns its own saved result, not a later review's result.

`getReferralWelcome` and `issueReferralWelcome` show the customer `held` with `FRAUD_HOLD` for every grant that a fraud check stopped, and only an administrator sees what the check said. `getReferralWelcome` reveals the coupon only to its customer or an administrator; the referrer does not receive another customer's incentive code. Public errors use `isReferralWelcomeError` and retain existing structural transaction, settings and promotion errors. Profile data and raw visitor tokens are not included in grant/review output. All effects are SQL in one active transaction; any attachment or final-record failure aborts the coupon, recipient and grant together.

The signup-to-first-purchase attribution bridge is separate tracked work. Do not infer it exists merely because a grant is issued, and do not duplicate it or an earning engine in a host route.

#### Durable signup attribution at purchase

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

#### Cookie-independent signup referral purchases

`/welcome` exports `freezeSignupReferralConversion(tx, dependencies, actor, input)`.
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
