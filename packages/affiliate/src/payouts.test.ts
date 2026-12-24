import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { appendEntry } from '@openprim/ledger'
import { ledgerEntryVesting, walletVesting, settleClawback } from '@openprim/ledger/vesting'
import { PayoutError, type PayoutProvider } from '@openprim/billing/payouts'
import { makeTestDb, closeTestDb, resetTables, type TestDb } from './test/pglite-db.js'
import { createUser } from './test/fixtures.js'
import { accrueCommission } from './accrual.js'
import { affiliateEntriesTable, affiliateEnrollmentsTable, affiliatePayoutsTable, affiliatePayoutTransfersTable } from './schema.js'
import { requestReviewedPayout, sendReviewedPayout, reconcileReviewedPayout, releaseUnsentPayout, cancelReviewedPayout } from './payouts.js'

let db: TestDb
let ownerId: string
let enrollmentId: string
const approval = { kind: 'manual' as const, actorId: 'admin-auth-id' }
beforeAll(async () => { db = await makeTestDb() }, 60_000)
afterAll(closeTestDb)
beforeEach(async () => {
  await resetTables(db)
  ownerId = (await createUser(db)).id
  enrollmentId = crypto.randomUUID()
  await db.insert(affiliateEnrollmentsTable).values({ id: enrollmentId, userId: ownerId, status: 'active', tosAcceptedAt: new Date(), tosVersion: 'test' })
  await db.transaction(tx => accrueCommission(tx, { userId: ownerId, amountMinor: 10_000n, entryType: 'affiliate_commission', sourceType: 'purchase', sourceId: crypto.randomUUID(), matureAt: new Date(0) }))
  await db.update(ledgerEntryVesting).set({ withdrawableAt: new Date(0), sweptAt: new Date() })
  await db.update(walletVesting).set({ withdrawableMinor: 10_000n }).where(eq(walletVesting.ownerId, ownerId))
})
function input() { return { payoutId: crypto.randomUUID(), funding: { kind: 'affiliate' as const, ownerId, enrollmentId }, amountMinor: 5000n, minimumMinor: 5000n, currency: 'USD', provider: 'paypal', recipient: { kind: 'email' as const, id: 'member@example.test' } } }
function provider(outcome: 'submitted' | 'paid' | 'failed' | 'unknown' = 'submitted'): PayoutProvider {
  return { provider: 'paypal', submitPayout: vi.fn(async () => outcome === 'failed' || outcome === 'unknown' ? { status: outcome, code: 'FIXTURE' } : { status: outcome, providerRef: 'TEST_BATCH' }),
    readPayout: vi.fn(async () => ({ status: 'paid' as const, providerRef: 'TEST_BATCH' })) }
}
async function balance() { const [row] = await db.select().from(walletVesting).where(eq(walletVesting.ownerId, ownerId)); return row! }

/** The refund of a commission, as a host records it. */
async function clawback(tx: Parameters<Parameters<TestDb['transaction']>[0]>[0], owner: string, earnedSourceId: string, part?: string): Promise<void> {
  const sourceId = ['clawback', earnedSourceId, ...(part ? [part] : [])].join(':')
  const { id } = await appendEntry(tx, { key: `refund_clawback:purchase:${sourceId}`, delta: -700n, reason: 'refund_clawback', ref: { userId: owner, sourceType: 'purchase', sourceId } })
  await tx.insert(affiliateEntriesTable).values({ entryId: id!, ownerId: owner, entryType: 'refund_clawback', sourceType: 'purchase', sourceId })
}

describe('secaudit-reviewed-payout SQL lifecycle', () => {
  it('reserves matured funds once, retains the tuple and rejects conflicting replay', async () => {
    const req = input()
    expect((await requestReviewedPayout(db, req)).state).toBe('ready')
    expect((await balance()).maturedMinor).toBe(5000n)
    expect((await requestReviewedPayout(db, req)).recipient).toEqual(req.recipient)
    expect((await balance()).maturedMinor).toBe(5000n)
    await expect(requestReviewedPayout(db, { ...req, amountMinor: 6000n })).rejects.toMatchObject({ code: 'PAYOUT_INVALID_STATE' })
    await expect(requestReviewedPayout(db, input())).rejects.toMatchObject({ code: 'PAYOUT_INVALID_STATE' })
  })
  it('enforces owner, threshold, active enrollment and both money ceilings', async () => {
    await expect(requestReviewedPayout(db, { ...input(), funding: { kind: 'affiliate', ownerId: crypto.randomUUID(), enrollmentId } })).rejects.toMatchObject({ code: 'PAYOUT_NOT_FOUND' })
    await expect(requestReviewedPayout(db, { ...input(), amountMinor: 4999n })).rejects.toMatchObject({ code: 'PAYOUT_BELOW_THRESHOLD' })
    await db.update(walletVesting).set({ withdrawableMinor: 4000n }).where(eq(walletVesting.ownerId, ownerId))
    await expect(requestReviewedPayout(db, input())).rejects.toMatchObject({ code: 'INSUFFICIENT_BALANCE' })
    await db.update(affiliateEnrollmentsTable).set({ status: 'suspended' }).where(eq(affiliateEnrollmentsTable.id, enrollmentId))
    await expect(requestReviewedPayout(db, input())).rejects.toMatchObject({ code: 'PAYOUT_INACTIVE_ENROLLMENT' })
    expect(await db.select().from(affiliatePayoutsTable)).toEqual([])
  })
  it('requires a human approval by default and sends once after the claim transaction commits', async () => {
    const req = input(); await requestReviewedPayout(db, req)
    const rail = provider()
    await expect(sendReviewedPayout(db, rail, { payoutId: req.payoutId, approval: { kind: 'automatic' } })).rejects.toMatchObject({ code: 'PAYOUT_AUTOMATION_DISABLED' })
    await expect(sendReviewedPayout(db, rail, { payoutId: req.payoutId, approval: { kind: 'manual', actorId: '' } })).rejects.toMatchObject({ code: 'PAYOUT_APPROVAL_REQUIRED' })
    let finish!: () => void
    const blocked = new Promise<void>(resolve => { finish = resolve })
    let claimed!: () => void
    const reachedProvider = new Promise<void>(resolve => { claimed = resolve })
    rail.submitPayout = vi.fn(async () => {
      const [row] = await db.select().from(affiliatePayoutTransfersTable)
      expect(row?.state).toBe('submitting')
      expect(row?.approvedBy).toBe('admin-auth-id')
      claimed(); await blocked
      return { status: 'submitted' as const, providerRef: 'TEST_BATCH' }
    })
    const first = sendReviewedPayout(db, rail, { payoutId: req.payoutId, approval })
    await reachedProvider
    expect((await sendReviewedPayout(db, rail, { payoutId: req.payoutId, approval })).state).toBe('submitting')
    finish()
    expect((await first).state).toBe('submitted')
    expect(rail.submitPayout).toHaveBeenCalledTimes(1)
    expect((await balance()).maturedMinor).toBe(5000n)
  })
  it('keeps optional automation explicitly gated and provider switching explicit', async () => {
    const req = input(); await requestReviewedPayout(db, req)
    const different = { ...provider(), provider: 'another-provider' }
    await expect(sendReviewedPayout(db, different, { payoutId: req.payoutId, approval })).rejects.toMatchObject({ code: 'PAYOUT_PROVIDER_MISMATCH' })
    expect(different.submitPayout).not.toHaveBeenCalled()
    const rail = provider()
    expect((await sendReviewedPayout(db, rail, { payoutId: req.payoutId, approval: { kind: 'automatic' }, automaticEnabled: true })).state).toBe('submitted')
  })
  it('never restores unknown submissions through the legacy sweeper or resubmits at reconciliation', async () => {
    const req = input(); await requestReviewedPayout(db, req)
    const rail = provider('unknown')
    expect((await sendReviewedPayout(db, rail, { payoutId: req.payoutId, approval })).state).toBe('unknown')
    await db.update(affiliatePayoutsTable).set({ processingAt: new Date(0) }).where(eq(affiliatePayoutsTable.id, req.payoutId))
    expect((await balance()).maturedMinor).toBe(5000n)
    expect((await reconcileReviewedPayout(db, rail, { payoutId: req.payoutId })).state).toBe('unknown')
    expect(rail.readPayout).not.toHaveBeenCalled()
    expect((await reconcileReviewedPayout(db, rail, { payoutId: req.payoutId, providerRef: 'TEST_BATCH' })).state).toBe('paid')
    await sendReviewedPayout(db, rail, { payoutId: req.payoutId, approval })
    expect(rail.submitPayout).toHaveBeenCalledTimes(1)
  })
  it('is not held up by the refund of a commission that has not matured', async () => {
    const req = input(); await requestReviewedPayout(db, req)
    const sourceId = crypto.randomUUID(), matureAt = new Date(Date.now() + 86_400_000)
    await db.transaction(async tx => {
      await accrueCommission(tx, { userId: ownerId, amountMinor: 700n, entryType: 'affiliate_commission', sourceType: 'purchase', sourceId, matureAt })
      await clawback(tx, ownerId, sourceId)
    })
    // The same purchase paid somebody else, too. Their open clawback stays theirs.
    const other = (await createUser(db)).id
    await db.transaction(tx => clawback(tx, other, sourceId, 'other'))
    expect((await sendReviewedPayout(db, provider(), { payoutId: req.payoutId, approval })).state).toBe('submitted')
  })

  it('is held up by an open refund of its owner, although the purchase has not matured for somebody else', async () => {
    const req = input(); await requestReviewedPayout(db, req)
    const sourceId = crypto.randomUUID(), other = (await createUser(db)).id
    await db.transaction(async tx => {
      await accrueCommission(tx, { userId: other, amountMinor: 700n, entryType: 'referral_reward', sourceType: 'purchase', sourceId, matureAt: new Date(Date.now() + 86_400_000) })
      await clawback(tx, ownerId, sourceId)
    })
    await expect(sendReviewedPayout(db, provider(), { payoutId: req.payoutId, approval })).rejects.toMatchObject({ code: 'PAYOUT_FUNDS_CHANGED' })
  })

  it('puts it on record when a released payout turns out to have been sent', async () => {
    const req = input(); await requestReviewedPayout(db, req)
    const rail = provider('unknown')
    await sendReviewedPayout(db, rail, { payoutId: req.payoutId, approval })
    await db.update(affiliatePayoutTransfersTable).set({ attemptedAt: new Date(0) }).where(eq(affiliatePayoutTransfersTable.payoutId, req.payoutId))
    await releaseUnsentPayout(db, { payoutId: req.payoutId })
    // A mistyped reference: the provider cannot confirm it, so it is not kept.
    const unconfirmed = { ...rail, readPayout: async (_request: unknown, ref: string) => ({ status: 'unknown' as const, providerRef: ref, code: 'FIXTURE' }) }
    expect(await reconcileReviewedPayout(db, unconfirmed, { payoutId: req.payoutId, providerRef: 'WRONG_BATCH' }))
      .toMatchObject({ state: 'failed', providerRef: null, errorCode: 'PAYOUT_NOT_SENT' })
    const found = () => reconcileReviewedPayout(db, rail, { payoutId: req.payoutId, providerRef: 'TEST_BATCH' })
    await expect(found()).rejects.toMatchObject({ code: 'PAYOUT_SENT_AFTER_RELEASE' })
    expect(await found()).toMatchObject({ state: 'failed', providerRef: 'TEST_BATCH', errorCode: 'PAYOUT_SENT_AFTER_RELEASE' })
  })

  it('leaves a payout the provider cannot make unsent, so that it can be cancelled', async () => {
    const req = input(); await requestReviewedPayout(db, req)
    const rail = { ...provider(), checkPayout: () => { throw new PayoutError('PAYOUT_UNSUPPORTED_CURRENCY') } }
    await expect(sendReviewedPayout(db, rail, { payoutId: req.payoutId, approval })).rejects.toMatchObject({ code: 'PAYOUT_UNSUPPORTED_CURRENCY' })
    expect(rail.submitPayout).not.toHaveBeenCalled()
    expect((await cancelReviewedPayout(db, req)).state).toBe('cancelled')
    expect((await balance()).maturedMinor).toBe(10_000n)
  })

  it('gives the funds of an unsent payout back once, and only when it can no longer be under way', async () => {
    const req = input(); await requestReviewedPayout(db, req)
    const release = () => releaseUnsentPayout(db, { payoutId: req.payoutId })
    await expect(release()).rejects.toMatchObject({ code: 'PAYOUT_INVALID_STATE' })
    await sendReviewedPayout(db, provider('unknown'), { payoutId: req.payoutId, approval })
    await expect(release()).rejects.toMatchObject({ code: 'PAYOUT_INVALID_STATE' })
    await db.update(affiliatePayoutTransfersTable).set({ attemptedAt: new Date(0) }).where(eq(affiliatePayoutTransfersTable.payoutId, req.payoutId))
    expect((await release()).state).toBe('failed')
    expect((await release()).state).toBe('failed')
    expect((await balance()).maturedMinor).toBe(10_000n)
    expect((await requestReviewedPayout(db, input())).state).toBe('ready')
  })

  it('never releases a payout that has a provider reference', async () => {
    const req = input(); await requestReviewedPayout(db, req)
    await sendReviewedPayout(db, provider('submitted'), { payoutId: req.payoutId, approval })
    await db.update(affiliatePayoutTransfersTable).set({ attemptedAt: new Date(0) }).where(eq(affiliatePayoutTransfersTable.payoutId, req.payoutId))
    await expect(releaseUnsentPayout(db, { payoutId: req.payoutId })).rejects.toMatchObject({ code: 'PAYOUT_INVALID_STATE' })
    expect((await balance()).maturedMinor).toBe(5000n)
  })

  it('restores a confirmed rejection once and refuses cancellation after submission', async () => {
    const req = input(); await requestReviewedPayout(db, req)
    const rail = provider('failed')
    expect((await sendReviewedPayout(db, rail, { payoutId: req.payoutId, approval })).state).toBe('failed')
    expect((await balance()).maturedMinor).toBe(10_000n)
    await reconcileReviewedPayout(db, rail, { payoutId: req.payoutId })
    expect((await balance()).maturedMinor).toBe(10_000n)
    const next = input(); await requestReviewedPayout(db, next)
    await sendReviewedPayout(db, provider(), { payoutId: next.payoutId, approval })
    await expect(cancelReviewedPayout(db, { payoutId: next.payoutId, funding: { kind: 'affiliate', ownerId, enrollmentId } })).rejects.toMatchObject({ code: 'PAYOUT_ALREADY_SENT' })
  })
  it('cancels an unsent request atomically and rejects foreign owner cancellation', async () => {
    const req = input(); await requestReviewedPayout(db, req)
    await expect(cancelReviewedPayout(db, { payoutId: req.payoutId, funding: { kind: 'affiliate', ownerId: crypto.randomUUID(), enrollmentId } })).rejects.toMatchObject({ code: 'PAYOUT_NOT_FOUND' })
    expect((await cancelReviewedPayout(db, { payoutId: req.payoutId, funding: { kind: 'affiliate', ownerId, enrollmentId } })).state).toBe('cancelled')
    await cancelReviewedPayout(db, { payoutId: req.payoutId, funding: { kind: 'affiliate', ownerId, enrollmentId } })
    expect((await balance()).maturedMinor).toBe(10_000n)
  })
  it('rechecks funds before approval instead of trusting an old reservation', async () => {
    const req = input(); await requestReviewedPayout(db, req)
    await db.update(walletVesting).set({ carriedDebtMinor: 1n }).where(eq(walletVesting.ownerId, ownerId))
    const rail = provider()
    await expect(sendReviewedPayout(db, rail, { payoutId: req.payoutId, approval })).rejects.toMatchObject({ code: 'PAYOUT_FUNDS_CHANGED' })
    expect(rail.submitPayout).not.toHaveBeenCalled()
  })
  it('retains funds if a broken provider returns an invalid result', async () => {
    const req = input(); await requestReviewedPayout(db, req)
    const rail = provider()
    rail.submitPayout = vi.fn(async () => ({ status: 'failed' }) as never)
    expect((await sendReviewedPayout(db, rail, { payoutId: req.payoutId, approval })).state).toBe('unknown')
    expect((await balance()).maturedMinor).toBe(5000n)
  })
  it('finds out about a payout whose answer was lost, when the provider can look it up by our ID', async () => {
    const req = input(); await requestReviewedPayout(db, req)
    const findPayout = vi.fn<NonNullable<PayoutProvider['findPayout']>>(async () => null)
    const rail = { ...provider('unknown'), findPayout }
    await sendReviewedPayout(db, rail, { payoutId: req.payoutId, approval })
    const ask = () => reconcileReviewedPayout(db, rail, { payoutId: req.payoutId })
    expect((await ask()).state).toBe('unknown')
    findPayout.mockRejectedValueOnce(new Error('offline'))
    expect((await ask()).state).toBe('unknown')
    findPayout.mockResolvedValue({ status: 'paid', providerRef: 'TEST_BATCH' })
    expect(await ask()).toMatchObject({ state: 'paid', providerRef: 'TEST_BATCH' })
    expect(rail.submitPayout).toHaveBeenCalledTimes(1)
    expect(rail.readPayout).not.toHaveBeenCalled()
    expect((await balance()).maturedMinor).toBe(5000n)
  })
  it('does not bind an unverified manual recovery reference', async () => {
    const req = input(); await requestReviewedPayout(db, req)
    const rail = provider('unknown')
    await sendReviewedPayout(db, rail, { payoutId: req.payoutId, approval })
    rail.readPayout = vi.fn(async () => ({ status: 'unknown' as const, providerRef: 'WRONG_BATCH', code: 'MISMATCH' }))
    const result = await reconcileReviewedPayout(db, rail, { payoutId: req.payoutId, providerRef: 'WRONG_BATCH' })
    expect(result.providerRef).toBeNull()
    expect(result.state).toBe('unknown')
  })
})

async function refundReservedCommission(amountMinor: bigint): Promise<void> {
  await db.transaction(async tx => {
    const sourceId = crypto.randomUUID()
    await accrueCommission(tx, { userId: ownerId, amountMinor: -amountMinor, entryType: 'refund_clawback', sourceType: 'refund', sourceId, matureAt: new Date(0) })
    await tx.update(affiliateEntriesTable).set({ consumedAt: new Date() }).where(eq(affiliateEntriesTable.sourceId, sourceId))
    await settleClawback(tx, { ownerId, amountMinor })
  })
}

describe('secaudit-reviewed-payout refund debt release', () => {
  it('cancels a partly refunded reservation without stranding the valid remainder', async () => {
    const req = { ...input(), amountMinor: 10_000n }
    await requestReviewedPayout(db, req)
    await refundReservedCommission(2_000n)
    expect(await balance()).toMatchObject({ maturedMinor: 0n, carriedDebtMinor: 2_000n })
    await cancelReviewedPayout(db, { payoutId: req.payoutId, funding: { kind: 'affiliate', ownerId, enrollmentId } })
    await cancelReviewedPayout(db, { payoutId: req.payoutId, funding: { kind: 'affiliate', ownerId, enrollmentId } })
    expect(await balance()).toMatchObject({ maturedMinor: 8_000n, carriedDebtMinor: 0n, withdrawableMinor: 8_000n, lifetimeEarnedMinor: 10_000n })
    const next = { ...input(), amountMinor: 8_000n }
    await requestReviewedPayout(db, next)
    expect((await sendReviewedPayout(db, provider('paid'), { payoutId: next.payoutId, approval })).state).toBe('paid')
    expect((await balance()).maturedMinor).toBe(0n)
  })
  it('does not recreate spendable money after a full refund and cancellation', async () => {
    const req = { ...input(), amountMinor: 10_000n }
    await requestReviewedPayout(db, req)
    await refundReservedCommission(10_000n)
    await cancelReviewedPayout(db, { payoutId: req.payoutId, funding: { kind: 'affiliate', ownerId, enrollmentId } })
    expect(await balance()).toMatchObject({ maturedMinor: 0n, carriedDebtMinor: 0n, withdrawableMinor: 0n, lifetimeEarnedMinor: 10_000n })
    await expect(requestReviewedPayout(db, input())).rejects.toMatchObject({ code: 'INSUFFICIENT_BALANCE' })
  })
  it('nets refund debt on a definite rejection after an in-flight provider submission', async () => {
    const req = { ...input(), amountMinor: 10_000n }
    await requestReviewedPayout(db, req)
    const rail = provider('failed')
    rail.submitPayout = vi.fn(async () => {
      await refundReservedCommission(2_000n)
      return { status: 'failed' as const, code: 'RECIPIENT_REJECTED' }
    })
    expect((await sendReviewedPayout(db, rail, { payoutId: req.payoutId, approval })).state).toBe('failed')
    await reconcileReviewedPayout(db, rail, { payoutId: req.payoutId })
    expect(await balance()).toMatchObject({ maturedMinor: 8_000n, carriedDebtMinor: 0n, withdrawableMinor: 8_000n, lifetimeEarnedMinor: 10_000n })
    expect(rail.submitPayout).toHaveBeenCalledOnce()
  })
})
