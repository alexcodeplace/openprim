/**
 * What `settleCharge` needs besides the payment provider: the ledger, and the charges that were started. Both are tables in your own
 * database, which is `neon(url, schema)` from `@openprim/db/neon` in an app, for example.
 */
import { billingSchema, dbIntents, pushSchema as pushBilling } from '@openprim/billing/store-db'
import { createPgliteClient } from '@openprim/db/pglite'
import { dbLedger, ledgerEntries, ledgerSchema, pushSchema as pushLedger } from '@openprim/ledger'

export async function createPayments() {
  const db = createPgliteClient({ schema: { ...ledgerSchema, ...billingSchema } })
  await pushLedger(db)
  await pushBilling(db)
  return {
    db,
    ledger: dbLedger(db),
    intentStore: dbIntents(db),
    /** What was booked, in the smallest unit. */
    booked: () => db.select({ delta: ledgerEntries.delta, reason: ledgerEntries.reason, ref: ledgerEntries.ref }).from(ledgerEntries),
  }
}

export type Payments = Awaited<ReturnType<typeof createPayments>>
