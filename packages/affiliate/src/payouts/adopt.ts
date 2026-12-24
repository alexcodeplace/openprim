import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm'
import type { PostgresTransaction, TransactionalDatabase } from '@openprim/db'
import { walletVesting } from '@openprim/ledger/vesting'
import { PayoutError } from '@openprim/billing/payouts'
import { ensurePayoutLedgerDebit, restorePayoutDebitInTx } from '../payout.js'
import { affiliateEnrollmentsTable, affiliatePayoutsTable, affiliatePayoutTransfersTable } from '../schema.js'
import { lockFunding } from './funding.js'
import type { ReviewedPayoutsDbSchema } from './types.js'

export interface AdoptedPayouts {
  /** Requested or approved. A person sends each one with `sendReviewedPayout`, or cancels it. */
  ready: string[]
  /** Sent, but nobody saved how it ended. Look each one up at Stripe, see the README. */
  unknown: string[]
  /** Nobody can send it: the partner has no Stripe account, or the balance no longer covers it. The money is back in the balance. */
  cancelled: string[]
  /** Under way, but never taken off the balance. Nothing was changed, so look at it yourself. */
  left: string[]
}

/**
 * Gives open payouts of earlier versions, which `settlePayout` sent, their place here. Run it once after the update, before anything
 * sends payouts. Payouts that have ended stay as they are, and running it again changes nothing. `currency` is the one you paid in.
 */
export async function adoptOldPayouts<S extends ReviewedPayoutsDbSchema>(db: TransactionalDatabase<S>, { currency }: { currency: string }): Promise<AdoptedPayouts> {
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) throw new PayoutError('PAYOUT_INVALID_INPUT')
  const old = await db.select({ id: affiliatePayoutsTable.id }).from(affiliatePayoutsTable)
    .leftJoin(affiliatePayoutTransfersTable, eq(affiliatePayoutTransfersTable.payoutId, affiliatePayoutsTable.id))
    .where(and(isNull(affiliatePayoutTransfersTable.payoutId), isNotNull(affiliatePayoutsTable.userId), open()))
  const result: AdoptedPayouts = { ready: [], unknown: [], cancelled: [], left: [] }
  for (const { id } of old) {
    const became = await db.transaction((tx) => adopt(tx, id, currency))
    if (became) result[became].push(id)
  }
  return result
}

const open = () => inArray(affiliatePayoutsTable.status, ['requested', 'approved', 'processing'])

async function adopt<S extends ReviewedPayoutsDbSchema>(tx: PostgresTransaction<S>, id: string, currency: string): Promise<keyof AdoptedPayouts | null> {
  const [source] = await tx.select({ ownerId: affiliatePayoutsTable.userId, enrollmentId: affiliatePayoutsTable.enrollmentId })
    .from(affiliatePayoutsTable).where(eq(affiliatePayoutsTable.id, id))
  if (!source?.ownerId || !source.enrollmentId) return null
  const { ownerId, enrollmentId } = source
  await lockFunding(tx, { kind: 'affiliate', ownerId, enrollmentId })
  const [payout] = await tx.select().from(affiliatePayoutsTable).where(and(eq(affiliatePayoutsTable.id, id), open())).for('update')
  const [known] = await tx.select({ id: affiliatePayoutTransfersTable.payoutId }).from(affiliatePayoutTransfersTable).where(eq(affiliatePayoutTransfersTable.payoutId, id))
  if (!payout || known) return null
  const [partner] = await tx.select({ accountId: affiliateEnrollmentsTable.stripeAccountId }).from(affiliateEnrollmentsTable).where(eq(affiliateEnrollmentsTable.id, enrollmentId))
  const sent = payout.status === 'processing'

  const [wallet] = await tx.select().from(walletVesting).where(eq(walletVesting.ownerId, ownerId)).for('update')
  const covered = payout.ledgerEntryId !== null || (wallet !== undefined && payout.amountAgorot > 0n
    && wallet.withdrawableMinor >= payout.amountAgorot && wallet.maturedMinor >= payout.amountAgorot)
  if (sent && !covered) return 'left'
  if (!sent && (!covered || !partner?.accountId)) {
    await tx.update(affiliatePayoutsTable).set({ status: 'cancelled' }).where(eq(affiliatePayoutsTable.id, id))
    if (payout.ledgerEntryId !== null) await restorePayoutDebitInTx(tx, ownerId, id, payout.amountAgorot)
    return 'cancelled'
  }

  await ensurePayoutLedgerDebit(tx, { id, userId: ownerId, amountAgorot: payout.amountAgorot, ledgerEntryId: payout.ledgerEntryId })
  await tx.insert(affiliatePayoutTransfersTable).values({
    payoutId: id, provider: 'stripe', currency, recipientKind: 'account', recipientId: partner?.accountId ?? 'unknown',
    ...(sent ? { state: 'unknown' as const, attemptedAt: payout.processingAt ?? payout.approvedAt ?? payout.requestedAt } : { state: 'ready' as const }),
  })
  // Sending is what approves a payout here, so an approval from before waits for a person again.
  if (!sent) await tx.update(affiliatePayoutsTable).set({ status: 'requested' }).where(eq(affiliatePayoutsTable.id, id))
  return sent ? 'unknown' : 'ready'
}
