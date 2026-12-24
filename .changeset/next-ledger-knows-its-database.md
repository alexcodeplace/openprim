---
"@openprim/ledger": minor
"@openprim/billing": minor
"@openprim/commerce-checkout": minor
"@openprim/commerce-orders": minor
---

The database is given once. `dbLedger(db)` of `@openprim/ledger` is a ledger that knows its database, and every call that books a payment or a refund takes that one value. The checkout doesn't ask for a ledger at all any more: it books in its own `db`. **Update the four packages together.** Entries and keys stay as they are.

| Before | After |
| --- | --- |
| `import { appendEntry } from '@openprim/ledger'`, `const ledger = { appendEntry }` | `import { dbLedger } from '@openprim/ledger'`, `const ledger = dbLedger(db)` |
| `confirmSettlement(chargeKey, payment, { ledger, db })` | `confirmSettlement(chargeKey, payment, { ledger })` |
| `confirmRefund(refundKey, refund, { ledger, db: tx })` in a transaction, and `confirmRefundFailed` | `confirmRefund(refundKey, refund, { ledger: dbLedger(tx) })` |
| `settleCharge(request, { provider, ledger, db, intentStore })` | `settleCharge(request, { provider, ledger, intentStore })` |
| `refundCharge(request, { provider, ledger, db })` | `refundCharge(request, { provider, ledger })` |
| `reconcileCharge(chargeKey, { …, ledger, db })` | `reconcileCharge(chargeKey, { …, ledger })` |
| `settleSavedCharge(request, { saved, intentStore, ledger, db })` of `@openprim/billing/saved` | `settleSavedCharge(request, { saved, intentStore, ledger })` |
| `ingestWebhook(request, { provider, dedupStore, dispatch, ledger, db })` | `ingestWebhook(request, { provider, dedupStore, dispatch, ledger })` |
| `reconcileOpenCharges({ db, ledger, … })` of `@openprim/billing/store-db`, with `{ appendEntry }` | the same, with `dbLedger(db)` |
| `CheckoutDeps` of `@openprim/commerce-checkout`: `{ provider, ledger, db, … }` | `{ provider, db, … }` |
| a ledger of your own: `{ appendEntry: (db, entry) => … }` | `{ append: (entry) => … }`. Hand over every field of `entry` |
| `Object.assign(yours, { knowsSameAs: appendEntry.knowsSameAs })` | removed. `dbLedger` is only in a ledger that can do it |
| `LedgerOutdatedError`, `isLedgerOutdatedError` of `@openprim/billing` | removed. A ledger that is too old has no `dbLedger` |
| types `LedgerSeam`, `LedgerDbBag` of `@openprim/billing` | `Ledger` of `@openprim/ledger`, `LedgerDeps` of `@openprim/billing` |
| types `SettleChargeDeps<S>`, `ReconcileChargeDeps<S>`, `RefundChargeDeps<S>`, `IngestWebhookDeps<S>`, `SettleSavedChargeDeps<S>` | the same without `<S>` |

**Take care with a transaction:** `dbLedger(db)` inside `db.transaction` books outside of it, also when the rest is undone. Write `dbLedger(tx)` there. TypeScript doesn't see the difference, as it didn't before.

`@openprim/commerce-checkout` needs the tables of the ledger in the same database: `pushSchema` of `@openprim/ledger`. If you passed `{ appendEntry }`, you have them. It brings `@openprim/ledger` with it now.
