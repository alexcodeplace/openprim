import { and, eq, or, sql } from 'drizzle-orm'
import type { PostgresTransaction } from '@openprim/db'
import { appendEntry, ledgerEntries, type LedgerSchema } from '@openprim/ledger'
import { ledgerEntryVesting, recomputeWithdrawable, settleClawback, walletVesting, type VestingSchema } from '@openprim/ledger/vesting'
import { InvalidSourceIdError } from './accrual.js'
import { AdjustmentNotAllowedError } from './errors.js'
import { computeOwnerEligibleAndPaid } from './maturity-sweep.js'
import { affiliateEntriesTable, type AffiliateSchema } from './schema.js'

type Schema = AffiliateSchema & LedgerSchema & VestingSchema

/** Who does it: what your sign-in returns. */
export type AffiliateUser = { userId: string; capabilities: Iterable<string> }

/** The permission that `adjustBalance` needs. */
const MANAGE = 'affiliate.manage'
const EARNED = ['affiliate_commission', 'referral_reward'] as const

export type ReverseCommissionInput = {
  /** What the commission was for, as you passed it to `accrueCommission`. */
  sourceType: string
  sourceId: string
  /** Each refund counts once. */
  refundId: string
  /** How much of the commission goes back. It takes no more than what is left of it. */
  amountMinor: bigint
  /** Only needed when one purchase gave both. */
  entryType?: typeof EARNED[number]
}

/**
 * Takes a commission or reward back after a refund, all of it or a part. While it is on hold, it comes off what is pending. After
 * that it comes off the balance, and what the balance doesn't cover stays as a debt that later earnings pay first. Returns how much
 * was taken back for this refund, also when you call it again: 0n when there was no commission, or nothing is left of it.
 */
export async function reverseCommission<S extends Schema>(tx: PostgresTransaction<S>, input: ReverseCommissionInput): Promise<bigint> {
  const { sourceType, sourceId, refundId, amountMinor, entryType } = input
  if (sourceId.includes(':')) throw new InvalidSourceIdError(sourceId)
  text(refundId, 'refundId')
  positive(amountMinor)
  // Two refunds of one purchase wait for each other here.
  const earned = await tx.select({ entryId: affiliateEntriesTable.entryId, userId: affiliateEntriesTable.ownerId, entryType: affiliateEntriesTable.entryType })
    .from(affiliateEntriesTable).where(and(
      eq(affiliateEntriesTable.sourceType, sourceType), eq(affiliateEntriesTable.sourceId, sourceId),
      or(...EARNED.filter((type) => entryType === undefined || type === entryType).map((type) => eq(affiliateEntriesTable.entryType, type))),
    )).for('update')
  const [earn, another] = earned
  if (!earn) return 0n
  if (another) throw new TypeError(`${sourceType} ${sourceId} gave a commission and a reward. Say which one with entryType`)
  const { userId } = earn

  // The sweep that moves a commission to the balance takes this row first, too.
  const [vesting] = await tx.select({ sweptAt: ledgerEntryVesting.sweptAt }).from(ledgerEntryVesting)
    .where(eq(ledgerEntryVesting.entryId, earn.entryId)).for('update')
  const onHold = !vesting?.sweptAt

  // The sweep finds what was taken back by this name. A purchase can give a commission and a reward, and one refund takes both back.
  const all = `clawback:${sourceId}`
  const name = `${all}:${earn.entryType}:${refundId}`
  const taken = await tx.select({ sourceId: affiliateEntriesTable.sourceId, delta: ledgerEntries.delta })
    .from(affiliateEntriesTable).innerJoin(ledgerEntries, eq(ledgerEntries.id, affiliateEntriesTable.entryId))
    .where(and(
      eq(affiliateEntriesTable.entryType, 'refund_clawback'), eq(affiliateEntriesTable.sourceType, sourceType), eq(affiliateEntriesTable.ownerId, userId),
      or(eq(affiliateEntriesTable.sourceId, all), sql`starts_with(${affiliateEntriesTable.sourceId}, ${`${all}:`})`),
      // An entry that an app wrote itself doesn't say what it takes back, so it counts.
      sql`coalesce(${ledgerEntries.ref} ->> 'originalEntryId', ${earn.entryId}) = ${earn.entryId}`,
    ))
  const before = taken.find((entry) => entry.sourceId === name)
  if (before) return -before.delta

  const [paid] = await tx.select({ delta: ledgerEntries.delta }).from(ledgerEntries).where(eq(ledgerEntries.id, earn.entryId))
  const left = taken.reduce((sum, { delta }) => sum + delta, paid?.delta ?? 0n)
  const amount = amountMinor < left ? amountMinor : left
  if (amount <= 0n) return 0n

  const saved = await save(tx, {
    userId, entryType: 'refund_clawback', sourceType, sourceId: name, delta: -amount, memo: `clawback of ${earn.entryType} entry ${earn.entryId}`,
    // Null means that the sweep still has to count it.
    consumedAt: onHold ? null : new Date(), ref: { originalEntryId: earn.entryId },
  })
  if (!saved) throw new Error(`The ledger has refund ${refundId} of ${sourceType} ${sourceId}, and the commissions don't`)
  if (onHold) {
    await tx.update(walletVesting).set({ pendingMinor: sql`greatest(${walletVesting.pendingMinor} - ${amount}, 0)`, updatedAt: new Date() })
      .where(eq(walletVesting.ownerId, userId))
    return amount
  }
  await settleClawback(tx, { ownerId: userId, amountMinor: amount })
  await updateWithdrawable(tx, userId)
  return amount
}

/**
 * Pays for a purchase with the balance of a user, up to `upTo`. Returns how much it took, and the same amount when you call it again
 * for this purchase. Take it off the total of the order in the same transaction.
 */
export async function spendBalance<S extends Schema>(tx: PostgresTransaction<S>, input: { userId: string; purchaseId: string; upTo: bigint }): Promise<bigint> {
  const { userId, purchaseId, upTo } = input
  if (purchaseId.includes(':')) throw new InvalidSourceIdError(purchaseId)
  text(purchaseId, 'purchaseId')
  if (upTo <= 0n) return 0n
  // Without a row there is nothing to lock.
  await tx.insert(walletVesting).values({ ownerId: userId, updatedAt: new Date() }).onConflictDoNothing({ target: walletVesting.ownerId })
  const [wallet] = await tx.select({ matured: walletVesting.maturedMinor, debt: walletVesting.carriedDebtMinor }).from(walletVesting)
    .where(eq(walletVesting.ownerId, userId)).for('update')
  // Look only after the lock, so that a second call finds what the first one took.
  const [before] = await tx.select({ delta: ledgerEntries.delta, userId: affiliateEntriesTable.ownerId })
    .from(affiliateEntriesTable).innerJoin(ledgerEntries, eq(ledgerEntries.id, affiliateEntriesTable.entryId))
    .where(and(eq(affiliateEntriesTable.entryType, 'redemption'), eq(affiliateEntriesTable.sourceType, 'purchase'), eq(affiliateEntriesTable.sourceId, purchaseId)))
  if (before) {
    if (before.userId !== userId) throw new TypeError(`purchase ${purchaseId} was paid with the balance of another user`)
    return -before.delta
  }
  const balance = (wallet?.matured ?? 0n) - (wallet?.debt ?? 0n)
  const amount = balance <= 0n ? 0n : balance < upTo ? balance : upTo
  // Saved also when it is nothing, so that a retry gets the same answer when a commission came meanwhile.
  const saved = await save(tx, { userId, entryType: 'redemption', sourceType: 'purchase', sourceId: purchaseId, delta: -amount, memo: purchaseId })
  if (!saved) throw new Error(`The ledger has purchase ${purchaseId} already, and the commissions don't`)
  if (amount === 0n) return 0n
  await settleClawback(tx, { ownerId: userId, amountMinor: amount })
  await updateWithdrawable(tx, userId)
  return amount
}

/**
 * Corrects a balance by hand, up or down. It needs the permission `affiliate.manage`. Each `key` counts once: false means that it was
 * done before. What you add can be spent, and it pays a debt first, but it can't be paid out. What you take away can leave a debt.
 */
export async function adjustBalance<S extends Schema>(
  tx: PostgresTransaction<S>, user: AffiliateUser, input: { userId: string; key: string; amountMinor: bigint; memo: string },
): Promise<boolean> {
  if (![...user.capabilities].includes(MANAGE)) throw new AdjustmentNotAllowedError()
  const { userId, key, amountMinor, memo } = input
  text(key, 'key')
  if (amountMinor === 0n) throw new RangeError('amountMinor must not be 0')
  if (!(await save(tx, { userId, entryType: 'adjustment', sourceType: 'manual', sourceId: key, delta: amountMinor, memo, ref: { by: user.userId } }))) return false
  if (amountMinor < 0n) {
    await settleClawback(tx, { ownerId: userId, amountMinor: -amountMinor })
    await updateWithdrawable(tx, userId)
    return true
  }
  const now = new Date()
  await tx.insert(walletVesting).values({ ownerId: userId, maturedMinor: amountMinor, lifetimeEarnedMinor: amountMinor, updatedAt: now }).onConflictDoUpdate({
    target: walletVesting.ownerId,
    set: {
      maturedMinor: sql`${walletVesting.maturedMinor} + greatest(${amountMinor} - ${walletVesting.carriedDebtMinor}, 0)`,
      carriedDebtMinor: sql`greatest(${walletVesting.carriedDebtMinor} - ${amountMinor}, 0)`,
      lifetimeEarnedMinor: sql`${walletVesting.lifetimeEarnedMinor} + ${amountMinor}`,
      updatedAt: now,
    },
  })
  return true
}

type NewEntry = {
  userId: string; entryType: 'refund_clawback' | 'redemption' | 'adjustment'; sourceType: string; sourceId: string; delta: bigint; memo: string
  consumedAt?: Date | null; ref?: Record<string, unknown>
}

/** Saves the money in the ledger and what it was for next to it. False when the ledger has it already. */
async function save<S extends Schema>(tx: PostgresTransaction<S>, { userId, entryType, sourceType, sourceId, delta, memo, consumedAt = null, ref }: NewEntry): Promise<boolean> {
  const { inserted, id } = await appendEntry(tx, {
    key: `${entryType}:${sourceType}:${sourceId}`, delta, reason: entryType, ref: { sourceType, sourceId, userId, memo, ...ref },
  })
  if (!inserted || id === null) return false
  await tx.insert(affiliateEntriesTable).values({ entryId: id, ownerId: userId, entryType, sourceType, sourceId, memo, consumedAt })
  return true
}

/** What can be paid out follows from the entries, and is never more than the balance. */
async function updateWithdrawable<S extends Schema>(tx: PostgresTransaction<S>, userId: string): Promise<void> {
  await recomputeWithdrawable(tx, { ownerId: userId }, () => computeOwnerEligibleAndPaid(tx, userId))
  await tx.update(walletVesting).set({
    withdrawableMinor: sql`least(${walletVesting.withdrawableMinor}, greatest(${walletVesting.maturedMinor} - ${walletVesting.carriedDebtMinor}, 0))`,
  }).where(eq(walletVesting.ownerId, userId))
}

function positive(amountMinor: bigint): void {
  if (typeof amountMinor !== 'bigint' || amountMinor <= 0n) throw new RangeError('amountMinor must be more than 0')
}

function text(value: string, field: string): void {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) throw new TypeError(`${field} must have 1 to 200 characters`)
}
