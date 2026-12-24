// @vitest-environment node
import { eq, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { pushAccountsSchema } from '@openprim/ledger/accounts'
import { getVesting, ledgerEntryVesting, walletVesting } from '@openprim/ledger/vesting'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'
import { accrueCommission } from './accrual.js'
import { adjustBalance, reverseCommission, spendBalance } from './balance.js'
import { sweepMaturation } from './maturity-sweep.js'
import { pushSchema } from './migrate.js'
import { requestReviewedPayout, reviewedPayoutsDbSchema as schema } from './payouts.js'
import { affiliateEnrollmentsTable } from './schema.js'

const DAY = 86_400_000
const past = new Date('2020-01-01T00:00:00Z')
const staff = { userId: 'staff-1', capabilities: ['affiliate.manage'] }

describe('one balance, several callers at once (real Postgres)', () => {
  let pg: Awaited<ReturnType<typeof startNativeProofDatabase<typeof schema>>>
  beforeAll(async () => { pg = await startNativeProofDatabase(schema, async (db) => { await pushAccountsSchema(db); await pushSchema(db) }) }, 120_000)
  afterAll(async () => { await pg?.stop() }, 30_000)

  /** A partner of their own for each test, with what they do. */
  function partner() {
    const userId = crypto.randomUUID(), purchase = crypto.randomUUID()
    return {
      userId,
      earn: (amountMinor: bigint, onHold = false) => pg.db.transaction((tx) => accrueCommission(tx, {
        userId, amountMinor, entryType: 'affiliate_commission', sourceType: 'purchase', sourceId: purchase, matureAt: onHold ? new Date(Date.now() + DAY) : past,
      })),
      refund: (refundId: string, amountMinor: bigint) =>
        pg.db.transaction((tx) => reverseCommission(tx, { sourceType: 'purchase', sourceId: purchase, refundId, amountMinor })),
      spend: (purchaseId: string, upTo: bigint) => pg.db.transaction((tx) => spendBalance(tx, { userId, purchaseId, upTo })),
      correct: (key: string, amountMinor: bigint) => pg.db.transaction((tx) => adjustBalance(tx, staff, { userId, key, amountMinor, memo: 'by hand' })),
      /** Pending, balance, debt. */
      now: async () => {
        const { pendingMinor, maturedMinor, carriedDebtMinor } = await getVesting(pg.db, userId)
        return [pendingMinor, maturedMinor, carriedDebtMinor]
      },
    }
  }
  const sweep = () => pg.db.transaction((tx) => sweepMaturation(tx, {
    getReferralSettings: async () => ({ holdDays: 0, disputeWindowDays: 0 }), getRedemptionFacts: async () => [],
  }))
  const sorted = (amounts: bigint[]) => [...amounts].sort((a, b) => (a < b ? -1 : 1))

  it('counts a commission once when its message comes several times', async () => {
    const { earn, now } = partner()
    const answers = await Promise.all([earn(1000n), earn(1000n), earn(1000n)])
    expect(answers.filter(({ inserted }) => inserted)).toHaveLength(1)
    expect(await now()).toEqual([0n, 1000n, 0n])
  })

  it('takes back no more than the commission when two refunds come', async () => {
    const { earn, refund, now } = partner()
    await earn(1000n)
    expect(sorted(await Promise.all([refund('refund-1', 700n), refund('refund-2', 700n)]))).toEqual([300n, 700n])
    expect(await now()).toEqual([0n, 0n, 0n])
  })

  it('takes a refund back once when its message comes several times', async () => {
    const { earn, refund, now } = partner()
    await earn(1000n)
    expect(await Promise.all([refund('refund-1', 400n), refund('refund-1', 400n), refund('refund-1', 400n)])).toEqual([400n, 400n, 400n])
    expect(await now()).toEqual([0n, 600n, 0n])
  })

  it('loses nothing when a refund comes while the timer moves the commission to the balance', async () => {
    for (let round = 0; round < 5; round += 1) {
      const { earn, refund, now } = partner()
      await earn(1000n, true)
      await pg.db.update(ledgerEntryVesting).set({ matureAt: past }).where(isNull(ledgerEntryVesting.sweptAt))
      const [back] = await Promise.all([refund('refund-1', 300n), sweep(), sweep()])
      // A timer leaves out what somebody else is working on, and the next one takes it.
      await sweep()
      expect([back, await now()]).toEqual([300n, [0n, 700n, 0n]])
    }
  })

  it('spends the balance once for two purchases, and once for a purchase that is sent twice', async () => {
    const one = partner(), two = partner()
    await one.earn(1000n)
    await two.earn(1000n)
    const [first, second, again] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
    expect(sorted(await Promise.all([one.spend(first, 800n), one.spend(second, 800n)]))).toEqual([200n, 800n])
    expect(await one.now()).toEqual([0n, 0n, 0n])
    expect(await Promise.all([two.spend(again, 800n), two.spend(again, 800n)])).toEqual([800n, 800n])
    expect(await two.now()).toEqual([0n, 200n, 0n])
  })

  it('makes a correction by hand once, and two different ones both', async () => {
    const { correct, now } = partner(), key = crypto.randomUUID()
    const answers = await Promise.all([correct(key, 500n), correct(key, 500n), correct(crypto.randomUUID(), 70n)])
    expect(answers.filter(Boolean)).toHaveLength(2)
    expect(await now()).toEqual([0n, 570n, 0n])
  })

  describe('and a payout', () => {
    async function ready() {
      const each = partner(), enrollmentId = crypto.randomUUID()
      await pg.db.insert(affiliateEnrollmentsTable).values({ id: enrollmentId, userId: each.userId, status: 'active', stripeAccountId: `acct_${enrollmentId}`, tosAcceptedAt: past, tosVersion: '1' })
      await each.earn(10_000n)
      await pg.db.update(ledgerEntryVesting).set({ withdrawableAt: past })
      await pg.db.update(walletVesting).set({ withdrawableMinor: 10_000n }).where(eq(walletVesting.ownerId, each.userId))
      const request = (payoutId: string) => requestReviewedPayout(pg.db, {
        payoutId, funding: { kind: 'affiliate', ownerId: each.userId, enrollmentId }, provider: 'stripe', currency: 'EUR', amountMinor: 6000n, minimumMinor: 100n,
        recipient: { kind: 'account', id: 'acct_1' },
      })
      return { ...each, request }
    }

    it('takes the money for one of two requests, and once for one that is sent twice', async () => {
      const { request, now } = await ready(), payoutId = crypto.randomUUID()
      const answers = await Promise.allSettled([request(payoutId), request(payoutId), request(crypto.randomUUID())])
      const done = answers.flatMap((answer) => (answer.status === 'fulfilled' ? [answer.value.payoutId] : []))
      expect(new Set(done).size).toBe(1)
      for (const answer of answers) if (answer.status === 'rejected') expect(answer.reason).toMatchObject({ code: 'PAYOUT_INVALID_STATE' })
      expect(await now()).toEqual([0n, 4000n, 0n])
    })

    it('never takes more than there is together with a purchase', async () => {
      const { request, spend, now } = await ready()
      const [payout, spent] = await Promise.allSettled([request(crypto.randomUUID()), spend(crypto.randomUUID(), 6000n)])
      expect(spent).toEqual({ status: 'fulfilled', value: payout.status === 'fulfilled' ? 4000n : 6000n })
      expect(await now()).toEqual([0n, payout.status === 'fulfilled' ? 0n : 4000n, 0n])
    })
  })
})
