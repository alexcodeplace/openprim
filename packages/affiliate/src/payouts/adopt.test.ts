import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { PayoutProvider } from '@openprim/billing/payouts'
import { ledgerEntryVesting, walletVesting } from '@openprim/ledger/vesting'
import { accrueCommission } from '../accrual.js'
import { debitPayoutInTx } from '../payout.js'
import { adoptOldPayouts, cancelReviewedPayout, reconcileReviewedPayout, releaseUnsentPayout, sendReviewedPayout } from '../payouts.js'
import { affiliateEnrollmentsTable, affiliatePayoutsTable, affiliatePayoutTransfersTable } from '../schema.js'
import { createUser } from '../test/fixtures.js'
import { closeTestDb, makeTestDb, resetTables, type TestDb } from '../test/pglite-db.js'

type Status = typeof affiliatePayoutsTable.$inferInsert.status

describe('payouts from before', () => {
  let db: TestDb
  beforeAll(async () => { db = await makeTestDb() }, 60_000)
  beforeEach(async () => { await resetTables(db) })
  afterAll(closeTestDb)

  /** A partner with 100.00, and a payout of 60.00 as an earlier version saved it. */
  async function old(status: Status, { account = 'acct_1' as string | null, debited = true, processingAt = null as Date | null } = {}) {
    const ownerId = (await createUser(db)).id, enrollmentId = crypto.randomUUID(), payoutId = crypto.randomUUID()
    await db.insert(affiliateEnrollmentsTable).values({ id: enrollmentId, userId: ownerId, status: 'active', stripeAccountId: account && account + ownerId.slice(0, 8), tosAcceptedAt: new Date(), tosVersion: '1' })
    await db.transaction((tx) => accrueCommission(tx, { userId: ownerId, amountMinor: 10_000n, entryType: 'affiliate_commission', sourceType: 'purchase', sourceId: crypto.randomUUID(), matureAt: new Date(0) }))
    await db.update(ledgerEntryVesting).set({ withdrawableAt: new Date(0), sweptAt: new Date() })
    await db.update(walletVesting).set({ withdrawableMinor: 10_000n }).where(eq(walletVesting.ownerId, ownerId))
    await db.insert(affiliatePayoutsTable).values({ id: payoutId, userId: ownerId, enrollmentId, amountAgorot: 6000n, status, idempotencyKey: payoutId, processingAt })
    if (debited) await db.transaction((tx) => debitPayoutInTx(tx, ownerId, payoutId, 6000n))
    const balance = async () => (await db.select().from(walletVesting).where(eq(walletVesting.ownerId, ownerId)))[0]!.maturedMinor
    return { payoutId, funding: { kind: 'affiliate' as const, ownerId, enrollmentId }, balance }
  }
  const adopt = () => adoptOldPayouts(db, { currency: 'ILS' })
  const payments: PayoutProvider = {
    provider: 'stripe',
    submitPayout: async ({ payoutId }) => ({ status: 'paid', providerRef: `tr_${payoutId}` }),
    readPayout: async (_request, providerRef) => ({ status: 'paid', providerRef }),
  }
  const approval = { kind: 'manual' as const, actorId: 'admin' }

  it.each<[Status, boolean]>([['requested', true], ['approved', true], ['approved', false]])('can be sent when they were %s (taken off the balance: %s)', async (status, debited) => {
    const { payoutId, balance } = await old(status, { debited })
    expect(await adopt()).toEqual({ ready: [payoutId], unknown: [], cancelled: [], left: [] })
    expect(await adopt()).toEqual({ ready: [], unknown: [], cancelled: [], left: [] })
    expect(await balance()).toBe(4000n)
    expect(await sendReviewedPayout(db, payments, { payoutId, approval })).toMatchObject({ state: 'paid', currency: 'ILS', amountMinor: 6000n })
    expect(await balance()).toBe(4000n)
  })

  it('can be cancelled, which gives the money back once', async () => {
    const { payoutId, funding, balance } = await old('approved', { debited: false })
    await adopt()
    expect((await cancelReviewedPayout(db, { payoutId, funding })).state).toBe('cancelled')
    expect(await balance()).toBe(10_000n)
  })

  it('that were under way end with what Stripe says, or give the money back', async () => {
    const [sent, lost] = [await old('processing', { processingAt: new Date(0) }), await old('processing', { processingAt: new Date(0) })]
    expect((await adopt()).unknown.sort()).toEqual([sent.payoutId, lost.payoutId].sort())
    expect(await reconcileReviewedPayout(db, payments, { payoutId: sent.payoutId, providerRef: 'tr_1' })).toMatchObject({ state: 'paid', providerRef: 'tr_1' })
    expect((await releaseUnsentPayout(db, { payoutId: lost.payoutId })).state).toBe('failed')
    expect([await sent.balance(), await lost.balance()]).toEqual([4000n, 10_000n])
  })

  it('that nobody can send are cancelled, and the balance has its money again', async () => {
    const homeless = await old('approved', { account: null })
    const uncovered = await old('requested', { debited: false })
    await db.update(walletVesting).set({ withdrawableMinor: 10n }).where(eq(walletVesting.ownerId, uncovered.funding.ownerId))
    expect((await adopt()).cancelled.sort()).toEqual([homeless.payoutId, uncovered.payoutId].sort())
    expect([await homeless.balance(), await uncovered.balance()]).toEqual([10_000n, 10_000n])
  })

  it('are left alone when it is not clear what to do with them', async () => {
    const homeless = await old('processing', { account: null, processingAt: new Date(0) })
    const changed = await old('approved')
    await db.update(affiliatePayoutsTable).set({ amountAgorot: 5000n }).where(eq(affiliatePayoutsTable.id, changed.payoutId))
    const result = await adopt()
    expect(result.left.sort()).toEqual([homeless.payoutId, changed.payoutId].sort())
    expect(result).toMatchObject({ ready: [], unknown: [], cancelled: [] })
    expect([await homeless.balance(), await changed.balance()]).toEqual([4000n, 4000n])
    // With an account, the next run takes it.
    await db.update(affiliateEnrollmentsTable).set({ stripeAccountId: 'acct_later' }).where(eq(affiliateEnrollmentsTable.id, homeless.funding.enrollmentId))
    expect((await adopt()).unknown).toEqual([homeless.payoutId])
  })

  it('come off the balance once, also when the payout does not say which entry of the ledger it is', async () => {
    const [sendable, homeless] = [await old('approved'), await old('approved', { account: null })]
    await db.update(affiliatePayoutsTable).set({ ledgerEntryId: null })
    expect(await adopt()).toEqual({ ready: [sendable.payoutId], unknown: [], cancelled: [homeless.payoutId], left: [] })
    expect([await sendable.balance(), await homeless.balance()]).toEqual([4000n, 10_000n])
    expect((await sendReviewedPayout(db, payments, { payoutId: sendable.payoutId, approval })).state).toBe('paid')
  })

  it('end with the transfer that an earlier version saved, and never with the one of another payout', async () => {
    const [ended, saved, lost] = [await old('paid'), await old('processing', { processingAt: new Date(0) }), await old('processing', { processingAt: new Date(0) })]
    await adopt()
    const transfer = (payoutId: string, stripeTransferId: string) => db.update(affiliatePayoutsTable).set({ stripeTransferId }).where(eq(affiliatePayoutsTable.id, payoutId))
    await transfer(ended.payoutId, 'tr_ended'); await transfer(saved.payoutId, 'tr_saved')
    await expect(releaseUnsentPayout(db, { payoutId: saved.payoutId })).rejects.toMatchObject({ code: 'PAYOUT_INVALID_STATE' })
    expect(await reconcileReviewedPayout(db, payments, { payoutId: saved.payoutId })).toMatchObject({ state: 'paid', providerRef: 'tr_saved' })
    await expect(reconcileReviewedPayout(db, payments, { payoutId: lost.payoutId, providerRef: 'tr_ended' })).rejects.toMatchObject({ code: 'PAYOUT_INVALID_STATE' })
    expect((await reconcileReviewedPayout(db, payments, { payoutId: lost.payoutId })).state).toBe('unknown')
  })

  it('that have ended stay as they are, and one that was never taken off the balance waits for a person', async () => {
    await old('paid'); await old('failed', { debited: false })
    const odd = await old('processing', { debited: false })
    await db.update(walletVesting).set({ withdrawableMinor: 0n }).where(eq(walletVesting.ownerId, odd.funding.ownerId))
    expect(await adopt()).toEqual({ ready: [], unknown: [], cancelled: [], left: [odd.payoutId] })
    expect(await db.select().from(affiliatePayoutTransfersTable)).toEqual([])
    await expect(adoptOldPayouts(db, { currency: 'ils' })).rejects.toMatchObject({ code: 'PAYOUT_INVALID_INPUT' })
  })
})
