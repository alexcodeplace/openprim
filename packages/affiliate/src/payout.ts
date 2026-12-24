// How a payout comes off the wallet of a partner, and back onto it. `payouts.ts` decides when.

import { and, eq, isNull, sql } from 'drizzle-orm'
import type { PostgresTransaction } from '@openprim/db'
import { appendEntry, debitWithRead, ledgerEntries, type LedgerSchema } from '@openprim/ledger'
import {
  recomputeWithdrawable,
  walletVesting,
  type VestingSchema,
  type WalletVesting,
} from '@openprim/ledger/vesting'
import { InsufficientBalanceError, InvalidPayoutAmountError } from './errors.js'
import {
  affiliateEntriesTable,
  affiliatePayoutsTable,
  type AffiliateSchema,
} from './schema.js'
import { computeOwnerEligibleAndPaid } from './maturity-sweep.js'
import { buildIdempotencyKey } from './accrual.js'

/** Sentinel when payout ledger row is missing or amount does not match. */
export class PayoutLedgerMismatchError extends Error {
  readonly code = 'PAYOUT_LEDGER_MISMATCH' as const
  readonly _affiliateError = 'PayoutLedgerMismatchError' as const

  constructor() {
    super('PAYOUT_LEDGER_MISMATCH')
    this.name = 'PayoutLedgerMismatchError'
  }
}

export function isPayoutLedgerMismatchError(e: unknown): e is PayoutLedgerMismatchError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { _affiliateError?: unknown })._affiliateError === 'PayoutLedgerMismatchError'
  )
}

function throwInsufficientForPayout(
  amountMinor: bigint,
  withdrawableMinor: bigint,
  maturedMinor: bigint,
): never {
  if (withdrawableMinor <= 0n || amountMinor > withdrawableMinor) {
    throw new InsufficientBalanceError('INSUFFICIENT_BALANCE', {
      requiredMinor: amountMinor,
      availableMinor: withdrawableMinor,
      bucket: 'withdrawable',
    })
  }
  throw new InsufficientBalanceError('INSUFFICIENT_BALANCE', {
    requiredMinor: amountMinor,
    availableMinor: maturedMinor,
    bucket: 'matured',
  })
}

/**
 * Lock wallet_vesting owner row, verify withdrawable+matured ceilings, append redemption
 * ledger row via core debitWithRead, decrement maturedMinor, recompute withdrawableMinor,
 * and link payout FK.
 *
 * Idempotent: if the ledger row already exists, balance is not double-debited.
 */
export async function debitPayoutInTx<
  S extends AffiliateSchema & LedgerSchema & VestingSchema,
>(
  tx: PostgresTransaction<S>,
  userId: string,
  payoutId: string,
  amountMinor: bigint,
): Promise<string> {
  if (amountMinor <= 0n) {
    throw new InvalidPayoutAmountError(amountMinor)
  }

  const idempotencyKey = buildIdempotencyKey('redemption', 'affiliate_payout', payoutId)

  const { inserted, id } = await debitWithRead(
    tx,
    {
      key: idempotencyKey,
      reason: 'redemption',
      ref: {
        sourceType: 'affiliate_payout',
        sourceId: payoutId,
        userId,
      },
      lock: {
        table: walletVesting,
        where: eq(walletVesting.ownerId, userId),
      },
    },
    async (locked: WalletVesting[]) => {
      const row = locked[0]
      const withdrawableMinor = row?.withdrawableMinor ?? 0n
      const maturedMinor = row?.maturedMinor ?? 0n

      if (
        withdrawableMinor <= 0n ||
        amountMinor > withdrawableMinor ||
        amountMinor > maturedMinor
      ) {
        throwInsufficientForPayout(amountMinor, withdrawableMinor, maturedMinor)
      }

      return {
        delta: -amountMinor,
        apply: async (applyTx) => {
          await applyTx
            .update(walletVesting)
            .set({
              maturedMinor: sql`${walletVesting.maturedMinor} - ${amountMinor}`,
              updatedAt: new Date(),
            })
            .where(eq(walletVesting.ownerId, userId))
        },
      }
    },
  )

  let entryId: string

  if (inserted && id !== null) {
    entryId = id

    await tx.insert(affiliateEntriesTable).values({
      entryId: id,
      ownerId: userId,
      entryType: 'redemption',
      sourceType: 'affiliate_payout',
      sourceId: payoutId,
      referralId: null,
      resolvedPct: null,
      memo: payoutId,
    })

    await tx
      .update(affiliatePayoutsTable)
      .set({ ledgerEntryId: id })
      .where(eq(affiliatePayoutsTable.id, payoutId))

    await recomputeWithdrawable(tx, { ownerId: userId }, async () => {
      const { eligibleMinor, paidMinor } = await computeOwnerEligibleAndPaid(tx, userId)
      return { eligibleMinor, paidMinor }
    })
  } else {
    const [existing] = await tx
      .select({ id: ledgerEntries.id })
      .from(ledgerEntries)
      .where(eq(ledgerEntries.idempotencyKey, idempotencyKey))
      .limit(1)

    if (!existing) {
      throw new Error(`PAYOUT_LEDGER_MISSING: ${payoutId}`)
    }

    entryId = existing.id

    await tx
      .update(affiliatePayoutsTable)
      .set({ ledgerEntryId: entryId })
      .where(eq(affiliatePayoutsTable.id, payoutId))
  }

  return entryId
}

/** Debit at most once — no-op when ledger_entry_id is already set. */
export async function ensurePayoutLedgerDebit<
  S extends AffiliateSchema & LedgerSchema & VestingSchema,
>(
  tx: PostgresTransaction<S>,
  payout: { id: string; userId: string; amountAgorot: bigint; ledgerEntryId: string | null },
): Promise<string> {
  if (payout.ledgerEntryId) return payout.ledgerEntryId
  return debitPayoutInTx(tx, payout.userId, payout.id, payout.amountAgorot)
}

/**
 * Admin settlement guard: idempotently ensure the redemption debit exists, then verify the
 * recorded ledger entry matches this payout — entryType 'redemption', sourceType 'affiliate_payout',
 * sourceId = payoutId, and the audit `-delta` equals `-amountAgorot` (bigint). Any mismatch throws
 * PayoutLedgerMismatchError. Returns the ledgerEntryId.
 */
export async function verifyPayoutReadyForSettlement<
  S extends AffiliateSchema & LedgerSchema & VestingSchema,
>(
  tx: PostgresTransaction<S>,
  payout: { id: string; userId: string; amountAgorot: bigint; ledgerEntryId: string | null },
): Promise<string> {
  const ledgerEntryId = await ensurePayoutLedgerDebit(tx, payout)

  const [row] = await tx
    .select({
      entryType: affiliateEntriesTable.entryType,
      sourceType: affiliateEntriesTable.sourceType,
      sourceId: affiliateEntriesTable.sourceId,
      delta: ledgerEntries.delta,
    })
    .from(affiliateEntriesTable)
    .innerJoin(ledgerEntries, eq(affiliateEntriesTable.entryId, ledgerEntries.id))
    .where(eq(affiliateEntriesTable.entryId, ledgerEntryId))
    .limit(1)

  if (
    !row ||
    row.entryType !== 'redemption' ||
    row.sourceType !== 'affiliate_payout' ||
    row.sourceId !== payout.id ||
    row.delta !== -payout.amountAgorot
  ) {
    throw new PayoutLedgerMismatchError()
  }

  return ledgerEntryId
}

/**
 * Restore wallet_vesting.maturedMinor after a failed/cancelled payout that already debited,
 * then recompute withdrawableMinor. Caller MUST mark the payout failed/cancelled in the same
 * tx before recompute so paidMinor excludes the released payout.
 * Idempotent on adjustment:affiliate_payout_reversal:<payoutId> (canonical key via buildIdempotencyKey; matches the fold + host-bridge reversal so cross-writer reversals dedup, never collide on affiliate_entries_idem_uq).
 */
export async function restorePayoutDebitInTx<
  S extends AffiliateSchema & LedgerSchema & VestingSchema,
>(
  tx: PostgresTransaction<S>,
  userId: string,
  payoutId: string,
  amountMinor: bigint,
): Promise<boolean> {
  if (amountMinor <= 0n) {
    throw new InvalidPayoutAmountError(amountMinor)
  }

  const reversalKey = buildIdempotencyKey('adjustment', 'affiliate_payout_reversal', payoutId)

  const { inserted, id } = await appendEntry(tx, {
    key: reversalKey,
    delta: amountMinor,
    reason: 'adjustment',
    ref: {
      sourceType: 'affiliate_payout_reversal',
      sourceId: payoutId,
      userId,
    },
  })

  if (!inserted || id === null) return false

  await tx
    .select()
    .from(walletVesting)
    .where(eq(walletVesting.ownerId, userId))
    .for('update')

  await tx
    .update(walletVesting)
    .set({
      maturedMinor: sql`${walletVesting.maturedMinor} + ${amountMinor}`,
      updatedAt: new Date(),
    })
    .where(eq(walletVesting.ownerId, userId))

  await tx.insert(affiliateEntriesTable).values({
    entryId: id,
    ownerId: userId,
    entryType: 'adjustment',
    sourceType: 'affiliate_payout_reversal',
    sourceId: payoutId,
    memo: `payout_failure_restore:${payoutId}`,
  })

  await recomputeWithdrawable(tx, { ownerId: userId }, async () => {
    const { eligibleMinor, paidMinor } = await computeOwnerEligibleAndPaid(tx, userId)
    return { eligibleMinor, paidMinor }
  })

  // A refund during the payout may have left a debt. It comes off the restored balance first, or it would block later payouts.
  await tx.update(walletVesting).set({
    maturedMinor: sql`greatest(${walletVesting.maturedMinor} - ${walletVesting.carriedDebtMinor}, 0)`,
    carriedDebtMinor: sql`greatest(${walletVesting.carriedDebtMinor} - ${walletVesting.maturedMinor}, 0)`,
    withdrawableMinor: sql`least(${walletVesting.withdrawableMinor}, greatest(${walletVesting.maturedMinor} - ${walletVesting.carriedDebtMinor}, 0))`,
    updatedAt: new Date(),
  }).where(eq(walletVesting.ownerId, userId))

  return true
}

/** A refund, debt or lost eligibility since the request means the balance no longer covers the payout. Locks the wallet. */
export async function payoutFundsChanged<S extends AffiliateSchema & LedgerSchema & VestingSchema>(
  tx: PostgresTransaction<S>,
  ownerId: string,
): Promise<boolean> {
  const [wallet] = await tx.select().from(walletVesting).where(eq(walletVesting.ownerId, ownerId)).for('update')
  const [unprocessedRefund] = await tx.select({ id: affiliateEntriesTable.entryId }).from(affiliateEntriesTable)
    .where(and(
      eq(affiliateEntriesTable.ownerId, ownerId),
      eq(affiliateEntriesTable.entryType, 'refund_clawback'),
      isNull(affiliateEntriesTable.consumedAt),
      // The clawback of a commission that has not matured is taken off when it does; that money was never in the balance.
      sql`NOT EXISTS (
        SELECT 1 FROM affiliate_entries earned
        JOIN ledger_entry_vesting vesting ON vesting.entry_id = earned.entry_id
        WHERE vesting.swept_at IS NULL
          AND earned.owner_id = ${affiliateEntriesTable.ownerId}
          AND earned.source_type = ${affiliateEntriesTable.sourceType}
          AND (${affiliateEntriesTable.sourceId} = 'clawback:' || earned.source_id
            OR starts_with(${affiliateEntriesTable.sourceId}, 'clawback:' || earned.source_id || ':'))
      )`,
    )).limit(1)
  const { eligibleMinor, paidMinor } = await computeOwnerEligibleAndPaid(tx, ownerId)
  return !wallet || wallet.carriedDebtMinor > 0n || unprocessedRefund !== undefined || eligibleMinor < paidMinor
}
