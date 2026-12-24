// @vitest-environment node
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ledgerEntries } from '@openprim/ledger'
import { getVesting } from '@openprim/ledger/vesting'
import { accrueCommission } from './accrual.js'
import { adjustBalance, reverseCommission, spendBalance } from './balance.js'
import { isPermissionDeniedError } from '@openprim/util/actor'
import { sweepMaturation, sweepWithdrawable } from './maturity-sweep.js'
import { affiliateEntriesTable } from './schema.js'
import { createUser } from './test/fixtures.js'
import { createPgliteMaturityHostStore } from './test/maturity-host-store-fixture.js'
import { closeTestDb, makeTestDb, resetTables, type TestDb } from './test/pglite-db.js'

const DAY = 86_400_000
const staff = { userId: 'staff-1', capabilities: ['affiliate.manage'] }

describe('the balance of a partner', () => {
  let db: TestDb
  let userId: string
  beforeAll(async () => { db = await makeTestDb() }, 60_000)
  afterAll(async () => { await closeTestDb() })
  beforeEach(async () => {
    await resetTables(db)
    userId = (await createUser(db)).id
  })

  type Earned = { sourceId?: string; onHold?: boolean; entryType?: 'affiliate_commission' | 'referral_reward' }
  const earn = (amountMinor: bigint, { sourceId = 'purchase-1', onHold = false, entryType = 'affiliate_commission' }: Earned = {}) => db.transaction((tx) =>
    accrueCommission(tx, { userId, amountMinor, entryType, sourceType: 'purchase', sourceId, matureAt: new Date(Date.now() + (onHold ? DAY : -DAY)) }))
  const reverse = (refundId: string, amountMinor: bigint, sourceId = 'purchase-1') =>
    db.transaction((tx) => reverseCommission(tx, { sourceType: 'purchase', sourceId, refundId, amountMinor }))
  const spend = (purchaseId: string, upTo: bigint) => db.transaction((tx) => spendBalance(tx, { userId, purchaseId, upTo }))
  const adjust = (key: string, amountMinor: bigint) => db.transaction((tx) => adjustBalance(tx, staff, { userId, key, amountMinor, memo: 'by hand' }))
  /** Pending, balance, debt. */
  const now = async () => {
    const { pendingMinor, maturedMinor, carriedDebtMinor } = await getVesting(db, userId)
    return [pendingMinor, maturedMinor, carriedDebtMinor]
  }
  const inLedger = async () => (await db.select({ delta: ledgerEntries.delta }).from(ledgerEntries)).reduce((sum, { delta }) => sum + delta, 0n)
  /** Everything on hold is ready now, and the timers run. */
  const mature = async () => {
    await db.execute(sql`UPDATE ledger_entry_vesting SET mature_at = now() - interval '1 day'`)
    await db.transaction((tx) => sweepMaturation(tx, createPgliteMaturityHostStore(tx)))
  }

  describe('reverseCommission', () => {
    it('takes a part back from the balance, once per refund', async () => {
      await earn(1000n)
      expect(await reverse('refund-1', 300n)).toBe(300n)
      expect(await reverse('refund-1', 300n)).toBe(300n)
      expect([await now(), await inLedger()]).toEqual([[0n, 700n, 0n], 700n])
      expect(await reverse('refund-2', 200n)).toBe(200n)
      expect(await now()).toEqual([0n, 500n, 0n])
    })

    it('takes it off what is on hold, and the timer moves only the rest to the balance', async () => {
      await earn(1000n, { onHold: true })
      expect(await reverse('refund-1', 300n)).toBe(300n)
      expect(await now()).toEqual([700n, 0n, 0n])
      await mature()
      expect([await now(), await inLedger()]).toEqual([[0n, 700n, 0n], 700n])
      expect(await reverse('refund-2', 1000n)).toBe(700n)
      expect(await now()).toEqual([0n, 0n, 0n])
    })

    it('takes no more than is left of the commission', async () => {
      await earn(1000n)
      expect([await reverse('refund-1', 800n), await reverse('refund-2', 800n), await reverse('refund-3', 1n)]).toEqual([800n, 200n, 0n])
      expect([await now(), await inLedger()]).toEqual([[0n, 0n, 0n], 0n])
    })

    it('leaves a debt when the money is spent, and the next commission pays it first', async () => {
      await earn(1000n)
      await spend('purchase-2', 900n)
      expect(await reverse('refund-1', 1000n)).toBe(1000n)
      expect(await now()).toEqual([0n, 0n, 900n])
      await earn(1500n, { sourceId: 'purchase-3' })
      expect([await now(), await inLedger()]).toEqual([[0n, 600n, 0n], 600n])
    })

    it('counts an entry that the app wrote itself before', async () => {
      await earn(1000n)
      await db.transaction(async (tx) => {
        const [entry] = await tx.insert(ledgerEntries).values({ delta: -400n, reason: 'refund_clawback', idempotencyKey: 'refund_clawback:purchase:clawback:purchase-1' }).returning()
        await tx.insert(affiliateEntriesTable).values({
          entryId: entry!.id, ownerId: userId, entryType: 'refund_clawback', sourceType: 'purchase', sourceId: 'clawback:purchase-1', consumedAt: new Date(),
        })
      })
      expect(await reverse('refund-1', 1000n)).toBe(600n)
    })

    it('does nothing for a purchase without a commission', async () => {
      expect(await reverse('refund-1', 300n, 'purchase-9')).toBe(0n)
      expect(await inLedger()).toBe(0n)
    })

    it('asks which one when a purchase gave a commission and a reward', async () => {
      await earn(1000n)
      await earn(500n, { entryType: 'referral_reward' })
      await expect(reverse('refund-1', 100n)).rejects.toThrow('entryType')
      expect(await db.transaction((tx) => reverseCommission(tx, { sourceType: 'purchase', sourceId: 'purchase-1', refundId: 'refund-1', amountMinor: 100n, entryType: 'referral_reward' }))).toBe(100n)
    })

    describe.each([['the same partner', false], ['two partners', true]])('of a purchase that gave a commission and a reward to %s', (_name, two) => {
      it.each([['on hold', true], ['in the balance', false]])('takes both back for one refund, while they are %s', async (_where, onHold) => {
        const other = two ? (await createUser(db)).id : userId
        await earn(1000n, { onHold })
        await db.transaction((tx) => accrueCommission(tx, {
          userId: other, amountMinor: 500n, entryType: 'referral_reward', sourceType: 'purchase', sourceId: 'purchase-1', matureAt: new Date(Date.now() + (onHold ? DAY : -DAY)),
        }))
        const back = (entryType: 'affiliate_commission' | 'referral_reward', amountMinor: bigint) =>
          db.transaction((tx) => reverseCommission(tx, { sourceType: 'purchase', sourceId: 'purchase-1', refundId: 'refund-1', amountMinor, entryType }))
        expect([await back('affiliate_commission', 600n), await back('referral_reward', 500n), await back('referral_reward', 500n)]).toEqual([600n, 500n, 500n])
        if (onHold) await mature()
        expect([await now(), await inLedger()]).toEqual([[0n, 400n, 0n], 400n])
        expect((await getVesting(db, other)).maturedMinor).toBe(two ? 0n : 400n)
      })
    })

    it.each([0n, -1n])('refuses to take back %s', async (amount) => {
      await earn(1000n)
      await expect(reverse('refund-1', amount)).rejects.toThrow(RangeError)
    })
  })

  describe('spendBalance', () => {
    it('takes what is there, up to the total, and once per purchase', async () => {
      await earn(1000n)
      expect(await spend('purchase-2', 300n)).toBe(300n)
      expect(await spend('purchase-2', 300n)).toBe(300n)
      expect(await spend('purchase-3', 5000n)).toBe(700n)
      expect(await spend('purchase-4', 100n)).toBe(0n)
      expect([await now(), await inLedger()]).toEqual([[0n, 0n, 0n], 0n])
    })

    it('takes nothing later for a purchase that got nothing at first', async () => {
      await earn(1000n, { onHold: true })
      expect(await spend('purchase-2', 300n)).toBe(0n)
      await mature()
      expect(await spend('purchase-2', 300n)).toBe(0n)
      expect(await spend('purchase-3', 300n)).toBe(300n)
      expect(await now()).toEqual([0n, 700n, 0n])
    })

    it('leaves what is on hold and what covers a debt alone', async () => {
      await earn(1000n, { onHold: true })
      expect(await spend('purchase-2', 300n)).toBe(0n)
      await adjust('fix-1', -200n)
      await adjust('fix-2', 500n)
      expect(await spend('purchase-3', 1000n)).toBe(300n)
    })

    it('lowers what can be paid out', async () => {
      await earn(1000n)
      await db.execute(sql`UPDATE ledger_entry_vesting SET withdrawable_at = now() - interval '1 day'`)
      await db.transaction((tx) => sweepWithdrawable(tx, createPgliteMaturityHostStore(tx)))
      expect((await getVesting(db, userId)).withdrawableMinor).toBe(1000n)
      await spend('purchase-2', 400n)
      expect((await getVesting(db, userId)).withdrawableMinor).toBe(600n)
      await reverse('refund-1', 500n)
      expect((await getVesting(db, userId)).withdrawableMinor).toBe(100n)
    })
  })

  describe('adjustBalance', () => {
    it('adds and takes away, once per key, and says who did it', async () => {
      expect([await adjust('fix-1', 500n), await adjust('fix-1', 500n), await adjust('fix-2', -200n)]).toEqual([true, false, true])
      expect([await now(), await inLedger()]).toEqual([[0n, 300n, 0n], 300n])
      const [entry] = await db.select().from(ledgerEntries).where(eq(ledgerEntries.idempotencyKey, 'adjustment:manual:fix-1'))
      expect(entry!.ref).toMatchObject({ by: 'staff-1', memo: 'by hand' })
    })

    it('needs the permission', async () => {
      const attempt = db.transaction((tx) => adjustBalance(tx, { userId, capabilities: ['affiliate.read'] }, { userId, key: 'fix-1', amountMinor: 500n, memo: '' }))
      await expect(attempt).rejects.toSatisfy(isPermissionDeniedError)
      expect(await inLedger()).toBe(0n)
    })
  })
})
