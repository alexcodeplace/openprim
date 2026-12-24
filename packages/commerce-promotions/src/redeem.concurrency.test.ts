import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { createPromotion } from './management.js'
import { startPg } from './pg-harness.js'
import { redeemPromo, releasePromo } from './redeem.js'
import { promo, promoReservation, promoUserUsage } from './schema.js'
import type { PromotionDefinition } from './types.js'

describe('one code for many buyers at the same moment (real Postgres)', () => {
  let pg: Awaited<ReturnType<typeof startPg>>
  beforeAll(async () => { pg = await startPg() }, 120_000)
  afterAll(async () => { await pg?.stop() }, 30_000)

  async function create(over: Partial<PromotionDefinition>) {
    const code = crypto.randomUUID().toUpperCase()
    const { promotion } = await pg.db.transaction((tx) => createPromotion(tx, { vendorId: null }, {
      operationId: code, definition: { code, kind: 'fixed', valueAmount: 500n, currency: 'USD', scope: { kind: 'all' }, eligibility: {}, active: true, ...over },
    }))
    const redeem = (checkoutId: string, userId = 'ada') => pg.db.transaction((tx) => redeemPromo(tx, {
      code, userId, checkoutId, isFirstPurchase: true, cart: { currency: 'USD', lines: [{ lineId: 'line-1', unitPrice: 2000n, qty: 1, vendorId: null }] },
    }))
    const uses = async () => (await pg.db.select().from(promo).where(eq(promo.id, promotion.id)))[0]!.uses
    return { promoId: promotion.id, redeem, uses, id: () => crypto.randomUUID() }
  }
  const release = (checkoutId: string) => pg.db.transaction((tx) => releasePromo(tx, checkoutId))

  it('gives the last use to one of them', async () => {
    const { redeem, uses, id } = await create({ maxUses: 1 })
    const answers = await Promise.all(Array.from({ length: 8 }, (_, buyer) => redeem(id(), `buyer-${buyer}`)))
    expect(answers.filter(({ ok }) => ok)).toHaveLength(1)
    expect(answers.filter(({ ok }) => !ok)).toEqual(Array(7).fill({ ok: false, reason: 'quota_exhausted' }))
    expect(await uses()).toBe(1)
  })

  it('lets a buyer use it once from two checkouts', async () => {
    const { promoId, redeem, id } = await create({ perUserCap: 1 })
    const answers = await Promise.all([redeem(id()), redeem(id()), redeem(id())])
    expect(answers.filter(({ ok }) => ok)).toHaveLength(1)
    expect(await pg.db.select().from(promoUserUsage).where(eq(promoUserUsage.promoId, promoId))).toMatchObject([{ uses: 1 }])
  })

  it('lets a buyer use one of two codes for a first purchase', async () => {
    const once = { eligibility: { firstPurchaseOnly: true }, perUserCap: 1 }
    const [one, two] = [await create(once), await create(once)]
    const buyers = Array.from({ length: 5 }, () => one.id())
    for (const buyer of buyers) {
      const answers = await Promise.all([one.redeem(one.id(), buyer), two.redeem(two.id(), buyer)])
      expect(answers.filter(({ ok }) => ok)).toHaveLength(1)
      expect(answers.find(({ ok }) => !ok)).toEqual({ ok: false, reason: 'not_first_purchase' })
    }
    expect(await one.uses() + await two.uses()).toBe(buyers.length)
  })

  it('counts a checkout once when its request comes twice', async () => {
    const { promoId, redeem, uses, id } = await create({ maxUses: 5 })
    const checkoutId = id()
    const answers = await Promise.all([redeem(checkoutId), redeem(checkoutId), redeem(checkoutId)])
    expect(new Set(answers.map((answer) => answer.ok && answer.redemptionId)).size).toBe(1)
    expect([await uses(), (await pg.db.select().from(promoReservation).where(eq(promoReservation.promoId, promoId))).length]).toEqual([1, 1])
  })

  it('takes one of two codes for the same checkout', async () => {
    const [one, two] = [await create({}), await create({})]
    const checkoutId = one.id()
    const answers = await Promise.allSettled([one.redeem(checkoutId), two.redeem(checkoutId)])
    expect(answers.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(await one.uses() + await two.uses()).toBe(1)
  })

  it('gives a use back once, also while others want it', async () => {
    const { redeem, uses, id } = await create({ maxUses: 1 })
    for (let round = 0; round < 5; round += 1) {
      const checkoutId = id()
      expect((await redeem(checkoutId)).ok).toBe(true)
      expect((await Promise.all([release(checkoutId), release(checkoutId)])).sort()).toEqual([false, true])
      expect(await uses()).toBe(0)
      // The buyer comes back while the timer ends their old try.
      await redeem(checkoutId)
      await Promise.all([release(checkoutId), redeem(checkoutId)])
      await release(checkoutId)
      expect(await uses()).toBe(0)
    }
  })
})
