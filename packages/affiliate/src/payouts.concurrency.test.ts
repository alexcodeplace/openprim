import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { PayoutProvider } from '@openprim/billing/payouts'
import { creditAccount, getAccountBalance, openAccount, pushAccountsSchema } from '@openprim/ledger/accounts'
import { ledgerEntryVesting, walletVesting } from '@openprim/ledger/vesting'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'
import { accrueCommission } from './accrual.js'
import { pushSchema } from './migrate.js'
import { adoptOldPayouts, cancelReviewedPayout, requestReviewedPayout, reviewedPayoutsDbSchema as schema, sendReviewedPayout } from './payouts.js'
import { affiliateEnrollmentsTable, affiliatePayoutsTable } from './schema.js'

describe('one payout, two callers at once (real Postgres)', () => {
  let pg: Awaited<ReturnType<typeof startNativeProofDatabase<typeof schema>>>
  beforeAll(async () => { pg = await startNativeProofDatabase(schema, async (db) => { await pushAccountsSchema(db); await pushSchema(db) }) }, 120_000)
  afterAll(async () => { await pg?.stop() }, 30_000)

  const approval = { kind: 'manual' as const, actorId: 'admin' }
  const past = new Date('2020-01-01T00:00:00Z')
  const rail = () => ({
    provider: 'stripe',
    submitPayout: vi.fn<PayoutProvider['submitPayout']>(async ({ payoutId }) => ({ status: 'paid', providerRef: `tr_${payoutId}` })),
    readPayout: vi.fn<PayoutProvider['readPayout']>(async (_request, providerRef) => ({ status: 'paid', providerRef })),
  })

  async function request() {
    const ownerRef = `seller:${crypto.randomUUID()}`
    const { id: accountId } = await pg.db.transaction((tx) => openAccount(tx, { ownerRef, purpose: 'proceeds', currency: 'EUR', kind: 'cash' }))
    await pg.db.transaction((tx) => creditAccount(tx, { accountId, ownerRef, operationId: 'sale', sourceType: 'order', sourceId: 'order-1', amountMinor: 10_000n, currency: 'EUR', matureAt: past, withdrawableAt: past }))
    const funding = { kind: 'account' as const, accountId, ownerRef }
    const payoutId = crypto.randomUUID()
    await requestReviewedPayout(pg.db, { payoutId, funding, provider: 'stripe', currency: 'EUR', amountMinor: 6000n, minimumMinor: 100n, recipient: { kind: 'account', id: 'acct_1' } })
    return { payoutId, funding, balance: async () => (await getAccountBalance(pg.db, { accountId, ownerRef })).maturedMinor }
  }

  it('is sent once when two people approve it', async () => {
    const { payoutId, balance } = await request(), payments = rail()
    const answers = await Promise.all([1, 2, 3].map(() => sendReviewedPayout(pg.db, payments, { payoutId, approval })))
    expect(payments.submitPayout).toHaveBeenCalledTimes(1)
    expect(answers.some(({ state }) => state === 'paid')).toBe(true)
    expect(await balance()).toBe(4000n)
  })

  it('is either sent or cancelled', async () => {
    const { payoutId, funding, balance } = await request(), payments = rail()
    const [sent, cancelled] = await Promise.allSettled([sendReviewedPayout(pg.db, payments, { payoutId, approval }), cancelReviewedPayout(pg.db, { payoutId, funding })])
    const wasSent = payments.submitPayout.mock.calls.length === 1
    expect(cancelled.status).toBe(wasSent ? 'rejected' : 'fulfilled')
    expect(sent.status).toBe('fulfilled')
    expect(await balance()).toBe(wasSent ? 4000n : 10_000n)
  })

  it('from an earlier version comes off the balance once when two servers start with the update', async () => {
    const ownerId = crypto.randomUUID(), enrollmentId = crypto.randomUUID(), payoutId = crypto.randomUUID()
    await pg.db.insert(affiliateEnrollmentsTable).values({ id: enrollmentId, userId: ownerId, status: 'active', stripeAccountId: 'acct_1', tosAcceptedAt: past, tosVersion: '1' })
    await pg.db.transaction((tx) => accrueCommission(tx, { userId: ownerId, amountMinor: 10_000n, entryType: 'affiliate_commission', sourceType: 'purchase', sourceId: payoutId, matureAt: past }))
    await pg.db.update(ledgerEntryVesting).set({ withdrawableAt: past, sweptAt: past })
    await pg.db.update(walletVesting).set({ withdrawableMinor: 10_000n }).where(eq(walletVesting.ownerId, ownerId))
    await pg.db.insert(affiliatePayoutsTable).values({ id: payoutId, userId: ownerId, enrollmentId, amountAgorot: 6000n, status: 'approved', idempotencyKey: payoutId })
    const answers = await Promise.all([adoptOldPayouts(pg.db, { currency: 'EUR' }), adoptOldPayouts(pg.db, { currency: 'EUR' })])
    expect(answers.flatMap(({ ready }) => ready)).toEqual([payoutId])
    const [wallet] = await pg.db.select().from(walletVesting).where(eq(walletVesting.ownerId, ownerId))
    expect(wallet?.maturedMinor).toBe(4000n)
  })
})
