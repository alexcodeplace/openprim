# Ledger

It keeps what a customer, a seller or a partner has, in any currency, with every change in the history. `appendEntry` counts each change once, and `debit` refuses more than there is.

More on the package page: [openprim.net/packages/ledger](https://openprim.net/packages/ledger)

```sh
npm install @openprim/ledger @openprim/billing @openprim/db drizzle-orm
```

`@openprim/billing` is only for the first example, which books a payment.

`pushSchema(db)` creates the tables, once: the journal and the balances from the root, vesting from `@openprim/ledger/vesting`. With
Drizzle Kit, export the tables from your schema file instead. `pushAccountsSchema` below creates all of them, and its own.

`appendEntry(tx, { key, delta, currency, reason })` saves an entry, once for each key. `dbLedger(db)` is the same ledger as one value that
knows its database, and `@openprim/billing` books payments and refunds with it. Pass a transaction, and the entry is saved together with your
own changes or not at all. The client has to be able to do transactions: for Neon, that is `neon(url, schema)` from `@openprim/db/neon`. With
Drizzle's own client for Neon over HTTP you get a `LedgerTransactionError`:

```ts
import { confirmSettlement } from '@openprim/billing'
import { dbLedger } from '@openprim/ledger'

await db.transaction(async (tx) => {
  await confirmSettlement(orderId, payment, { ledger: dbLedger(tx) })
  await tx.update(orders).set({ status: 'paid' }).where(eq(orders.id, orderId))
})
```

## Monetary accounts

`@openprim/ledger/accounts` keeps one immutable identity for each owner, purpose and currency. A seller's proceeds, an affiliate's cash earnings and a customer's referral credit can therefore use different accounts even when their owner is the same person.

Each account delegates balance changes to the existing journal and `wallet_vesting` projection. Account metadata identifies original earnings, capped reversals and spending reservations. It does not maintain another competing account-balance column.

```ts
import { pglite } from '@openprim/db/pglite'
import {
  accountsDbSchema, pushAccountsSchema, openAccount, creditAccount,
  getAccountBalance, reserveAccountFunds, consumeAccountReservation,
} from '@openprim/ledger/accounts'

const db = pglite(accountsDbSchema)
await pushAccountsSchema(db) // Explicit setup, never an import-time side effect.

const account = await db.transaction(tx => openAccount(tx, {
  ownerRef: 'customer:example', purpose: 'referral', currency: 'JPY', kind: 'credit',
}))
const target = { accountId: account.id, ownerRef: account.ownerRef }

await db.transaction(tx => creditAccount(tx, {
  ...target, operationId: 'qualification-1', sourceType: 'referral',
  sourceId: 'purchase-1', amountMinor: 1400n, currency: 'JPY',
  matureAt: new Date(), withdrawableAt: null,
}))

const reservation = await db.transaction(tx => reserveAccountFunds(tx, {
  ...target, operationId: 'checkout-1', amountMinor: 400n, currency: 'JPY', use: 'purchase',
}))
// Once the purchase is committed, record it without debiting a second time.
await db.transaction(tx => consumeAccountReservation(tx, target, reservation.id))
const balance = await getAccountBalance(db, target)
// balance.maturedMinor === 1000n; credit-kind accounts cannot fund cash payouts.
```

PGlite is convenient for local examples and single-connection tests. Real contention is separately tested with PostgreSQL and two connections; PGlite alone is not a concurrency proof. Production hosts register the exported schemas and use their chosen supported transaction-capable database adapter.

## Financial guarantees and responsibilities

The root entrypoint provides the existing signed-delta journal and guarded debit operations. Vesting, lifetime totals and monetary accounts are opt-in capabilities. The journal is not presented as a complete double-entry accounting system.

Account operations require an authentic active transaction from `@openprim/db`; reads require the matching account ID and owner reference. The authenticated application supplies the owner and business authorization. Never accept a client-selected owner, earning amount or eligibility event without checking its domain authority.

Amounts are positive bigint minor units, bounded to signed 64-bit storage. Currency is explicit and cannot be changed on an account. There is no implicit currency conversion or legacy-balance migration. A credit account is not convertible into a cash account by reopening it.

An operation ID identifies one immutable request in its account and operation kind. Exact retries return the original record. Changed amounts, sources, uses or dates conflict. Reversals cannot exceed the original earning; restorations cannot exceed the original reserved principal. Restoration offsets refund debt and never increases lifetime earnings.

`matureAccountCredits` processes a bounded batch and reports remaining due work. Cash eligibility requires both maturity and an explicit withdrawal-authorization timestamp. `assertAccountPayoutReady` rechecks actual funding after refunds or freezes, including deficits which have no carried debt. It does not submit a payout.

Provider submission, verified outcome handling and read-only reconciliation belong to the existing reviewed payout orchestration, not this ledger capability. Unknown external outcomes must retain their reservations. Calling a restoration primitive is not evidence that an external transfer failed.

See the package tests for supported inputs, validation bounds, and retry behavior.
