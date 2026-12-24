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

  it('that have ended stay as they are, and one that was never taken off the balance waits for a person', async () => {
    await old('paid'); await old('failed', { debited: false })
    const odd = await old('processing', { debited: false })
    await db.update(walletVesting).set({ withdrawableMinor: 0n }).where(eq(walletVesting.ownerId, odd.funding.ownerId))
    expect(await adopt()).toEqual({ ready: [], unknown: [], cancelled: [], left: [odd.payoutId] })
    expect(await db.select().from(affiliatePayoutTransfersTable)).toEqual([])
    await expect(adoptOldPayouts(db, { currency: 'ils' })).rejects.toMatchObject({ code: 'PAYOUT_INVALID_INPUT' })
  })
})
