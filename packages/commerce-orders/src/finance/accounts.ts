import { and, eq, inArray } from 'drizzle-orm'
import type { PostgresTransaction, Querier } from '@openprim/db'
import { ledgerEntries } from '@openprim/ledger'
import { ledgerAccounts, accountReservations } from '@openprim/ledger/accounts'
import type { OrderFinanceSchema } from './schema.js'
import type { OrderAccountFunding } from './types.js'
import { integrity } from './rows.js'
import { OrderFinanceError } from './errors.js'

/** Verifies the original claimed principal; only ledger's published operations mutate it. */
export async function verifyAccountFunding<S extends OrderFinanceSchema>(tx: PostgresTransaction<S>, funding: OrderAccountFunding,
  buyerUserId: string | null, currency: string, initialBinding: boolean): Promise<void> {
  if (buyerUserId === null || funding.ownerRef !== buyerUserId) throw new OrderFinanceError('ORDER_FINANCE_NOT_FOUND')
  const [account] = await tx.select().from(ledgerAccounts).where(and(eq(ledgerAccounts.id, funding.accountId), eq(ledgerAccounts.ownerRef, funding.ownerRef))).for('update')
  if (!account) throw new OrderFinanceError('ORDER_FINANCE_NOT_FOUND')
  const [reservation] = await tx.select().from(accountReservations)
    .where(and(eq(accountReservations.id, funding.reservationId), eq(accountReservations.accountId, account.id))).limit(1)
  if (!reservation) throw new OrderFinanceError('ORDER_FINANCE_NOT_FOUND')
  if (account.currency !== currency || (initialBinding && account.status !== 'active') || reservation.use !== 'purchase'
    || reservation.state !== 'reserved' || reservation.restoredMinor !== 0n || reservation.amountMinor !== funding.amountMinor) {
    throw new OrderFinanceError('ORDER_FINANCE_CONFLICT')
  }
  const [entry] = await tx.select().from(ledgerEntries).where(eq(ledgerEntries.id, reservation.id)).limit(1)
  integrity(entry !== undefined && entry.delta === -funding.amountMinor && entry.currency === currency)
}
/** An existing idempotency key must represent the same actual currency and amount, not merely exist. */
export async function verifyCashJournal<S extends OrderFinanceSchema>(q: Querier<S>, keys: string | string[], amount: bigint, currency: string): Promise<void> {
  const entries = await q.select().from(ledgerEntries).where(inArray(ledgerEntries.idempotencyKey, [keys].flat()))
  integrity(entries.length > 0 && entries.every(entry => entry.delta === amount && entry.currency === currency))
}
