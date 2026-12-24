import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import { hash } from './input.js'
import { createPromotion } from './management.js'
import { pushSchema } from './migrate.js'
import { getPromotion } from './reads.js'
import { checkPromo, redeemPromo, releasePromo } from './redeem.js'
import { promo, promoReservation, promoReservationLine, promotionsSchema, promoUserUsage } from './schema.js'
import type { CheckPromoInput, DiscountLine, PromotionDefinition } from './types.js'

const lines: DiscountLine[] = [
  { lineId: 'line-a', unitPrice: 1001n, qty: 1, vendorId: 'vendor-1' },
  { lineId: 'line-b', unitPrice: 999n, qty: 1, vendorId: 'vendor-2' },
]
const question = (over: Partial<CheckPromoInput> = {}): CheckPromoInput => ({ code: 'WELCOME', userId: 'ada', cart: { currency: 'USD', lines }, ...over })

describe('a promotion code', () => {
  let db: ReturnType<typeof createPgliteClient<typeof promotionsSchema>>
  beforeAll(async () => {
    db = createPgliteClient({ schema: promotionsSchema })
    await pushSchema(db)
  })
  beforeEach(async () => { await db.execute(sql`TRUNCATE promo_reservation_line, promo_reservation, promo_recipient, promo_user_usage, promo CASCADE`) })
  afterAll(async () => { await db?.$client.close() })

  const create = (over: Partial<PromotionDefinition> = {}, { vendorId = null, recipientUserIds }: { vendorId?: string | null; recipientUserIds?: string[] } = {}) =>
    db.transaction((tx) => createPromotion(tx, { vendorId }, {
      operationId: crypto.randomUUID(), definition: { code: 'WELCOME', kind: 'percentage', percent: 10, scope: { kind: 'all' }, eligibility: {}, active: true, ...over },
      ...(recipientUserIds ? { recipientUserIds } : {}),
    }))
  const redeem = (checkoutId: string, over: Partial<CheckPromoInput> = {}) => db.transaction((tx) => redeemPromo(tx, { ...question(over), checkoutId }))
  const release = (checkoutId: string) => db.transaction((tx) => releasePromo(tx, checkoutId))
  /** Uses by everybody, and by each buyer. */
  const counted = async () => [(await db.select().from(promo))[0]?.uses, Object.fromEntries((await db.select().from(promoUserUsage)).map(({ userId, uses }) => [userId, uses]))]

  it('is checked, used once for a checkout, and given back once', async () => {
    const { promotion } = await create({ maxUses: 5, perUserCap: 1 })
    const discount = { total: 200n, funder: 'platform', perLine: [{ lineId: 'line-a', amount: 100n }, { lineId: 'line-b', amount: 100n }] }
    expect(await checkPromo(db, question())).toEqual({ ok: true, promoId: promotion.id, discount })
    expect(await counted()).toEqual([0, {}])

    const used = await redeem('order-1')
    expect(used).toEqual({ ok: true, promoId: promotion.id, redemptionId: expect.any(String), discount })
    expect(await redeem('order-1')).toEqual(used)
    expect(await counted()).toEqual([1, { ada: 1 }])
    expect(await redeem('order-2')).toEqual({ ok: false, reason: 'per_user_cap_reached' })

    expect([await release('order-1'), await release('order-1'), await release('order-9')]).toEqual([true, false, false])
    expect(await counted()).toEqual([0, { ada: 0 }])
    expect(await redeem('order-1')).toMatchObject({ ok: true, discount })
    expect([await counted(), (await db.select().from(promoReservationLine)).length]).toEqual([[1, { ada: 1 }], 2])
  })

  it('for a first purchase is used once by a buyer, also when it was saved without a limit for each buyer', async () => {
    await create({ eligibility: { firstPurchaseOnly: true }, perUserCap: 1 })
    await db.update(promo).set({ perUserCap: null })
    const first = { isFirstPurchase: true }
    expect(await redeem('order-1', first)).toMatchObject({ ok: true })
    expect(await redeem('order-2', first)).toEqual({ ok: false, reason: 'not_first_purchase' })
    expect(await checkPromo(db, question({ ...first, checkoutId: 'order-1' }))).toMatchObject({ ok: true })
    expect(await redeem('order-3', { ...first, userId: 'bob' })).toMatchObject({ ok: true })
    // Nobody paid the first order, so the buyer has it again.
    expect(await release('order-1')).toBe(true)
    expect(await redeem('order-2', first)).toMatchObject({ ok: true })
  })

  it('for a first purchase is refused while the buyer has used another one for it', async () => {
    const once = { eligibility: { firstPurchaseOnly: true }, perUserCap: 1 }
    await create(once)
    await create({ ...once, code: 'HELLO' })
    await create({ ...once, code: 'SHOP' }, { vendorId: 'vendor-1' })
    await create({ code: 'ALWAYS' })
    const first = { isFirstPurchase: true }, refused = { ok: false, reason: 'not_first_purchase' }
    expect(await redeem('order-1', first)).toMatchObject({ ok: true })
    expect(await checkPromo(db, question({ ...first, code: 'HELLO' }))).toEqual(refused)
    expect(await redeem('order-2', { ...first, code: 'HELLO' })).toEqual(refused)
    expect(await redeem('order-2', { ...first, code: 'SHOP', vendorId: 'vendor-1' })).toEqual(refused)
    expect(await redeem('order-3', { ...first, code: 'ALWAYS' })).toMatchObject({ ok: true })
    expect(await redeem('order-4', { ...first, code: 'HELLO', userId: 'bob' })).toMatchObject({ ok: true })
    // A new checkout takes the place of the first one, with another code.
    expect(await checkPromo(db, question({ ...first, code: 'HELLO', checkoutId: 'order-1' }))).toMatchObject({ ok: true })
    expect(await checkPromo(db, question({ ...first, code: 'HELLO', checkoutId: 'order-3' }))).toEqual(refused)
    await release('order-1')
    expect(await redeem('order-2', { ...first, code: 'HELLO' })).toMatchObject({ ok: true })
    expect(await redeem('order-1', first)).toEqual(refused)
  })

  it('is checked as if a checkout had given it back, for the one that takes its place', async () => {
    await create({ maxUses: 1, perUserCap: 1 })
    expect(await checkPromo(db, question({ checkoutId: 'order-1' }))).toMatchObject({ ok: true })
    await redeem('order-1')
    expect(await checkPromo(db, question())).toEqual({ ok: false, reason: 'quota_exhausted' })
    expect(await checkPromo(db, question({ checkoutId: 'order-1' }))).toMatchObject({ ok: true, discount: { total: 200n } })
    expect(await checkPromo(db, question({ checkoutId: 'order-1', userId: 'bob' }))).toMatchObject({ ok: true })
    expect(await checkPromo(db, question({ checkoutId: 'order-2' }))).toMatchObject({ ok: false })
    expect(await counted()).toEqual([1, { ada: 1 }])
    await release('order-1')
    await redeem('order-3')
    expect(await checkPromo(db, question({ checkoutId: 'order-1' }))).toMatchObject({ ok: false })
  })

  it('is given back also when it has no limit for each buyer', async () => {
    await create({ maxUses: 1 })
    await redeem('order-1', { userId: null })
    expect(await redeem('order-2')).toEqual({ ok: false, reason: 'quota_exhausted' })
    expect([await release('order-1'), await counted()]).toEqual([true, [0, {}]])
  })

  it('is not used for another cart, buyer or code under the same checkout', async () => {
    await create()
    await create({ code: 'OTHER' })
    await redeem('order-1')
    for (const over of [{ userId: 'bob' }, { code: 'OTHER' }, { cart: { currency: 'USD', lines: lines.slice(0, 1) } }]) {
      await expect(redeem('order-1', over)).rejects.toMatchObject({ code: 'PROMOTION_CONFLICT' })
    }
    await release('order-1')
    expect(await redeem('order-1', { code: 'OTHER' })).toMatchObject({ ok: true })
  })

  it('knows a code in small letters, and says so when there is none', async () => {
    await create()
    expect(await checkPromo(db, question({ code: ' welcome ' }))).toMatchObject({ ok: true })
    for (const code of ['NOPE', '']) expect(await checkPromo(db, question({ code }))).toEqual({ ok: false, reason: 'not_found' })
    expect(await checkPromo(db, question({ cart: { currency: '', lines: [] } }))).toMatchObject({ ok: false })
  })

  it('counts nothing when the order is not saved', async () => {
    await create()
    await expect(db.transaction(async (tx) => {
      await redeemPromo(tx, { ...question(), checkoutId: 'order-1' })
      throw new Error('no stock')
    })).rejects.toThrow('no stock')
    expect([await counted(), await db.select().from(promoReservation)]).toEqual([[0, {}], []])
  })

  it('of a vendor takes something off their own products only', async () => {
    await create({}, { vendorId: 'vendor-1' })
    expect(await checkPromo(db, question())).toEqual({ ok: false, reason: 'not_found' })
    expect(await redeem('order-1', { vendorId: 'vendor-1' })).toMatchObject({ ok: true, discount: { total: 100n, funder: 'vendor', perLine: [{ lineId: 'line-a' }] } })
    expect(await checkPromo(db, question({ vendorId: 'vendor-1', cart: { currency: 'USD', lines: lines.slice(1) } }))).toEqual({ ok: false, reason: 'out_of_scope' })
  })

  it('is only for the buyers on its list, whatever the caller says', async () => {
    await create({ eligibility: { allowlistOnly: true } }, { recipientUserIds: ['ada'] })
    expect(await checkPromo(db, question())).toMatchObject({ ok: true })
    expect(await checkPromo(db, { ...question({ userId: 'bob' }), isAllowlisted: true } as CheckPromoInput)).toEqual({ ok: false, reason: 'not_on_allowlist' })
  })

  it('works for a promotion that the app saved itself', async () => {
    await db.insert(promo).values({ code: 'Summer 26', kind: 'percentage', valueBps: 1000, scope: { kind: 'all' }, eligibility: {}, funder: 'platform', vendorId: 'vendor-1' })
    expect(await redeem('order-1', { code: 'Summer 26', vendorId: 'vendor-1' })).toMatchObject({ ok: true })
    expect(await release('order-1')).toBe(true)
  })

  it('that would take nothing off is not used', async () => {
    await create({ kind: 'bogo', percent: undefined, bogo: { buyQty: 5, getQty: 1 } })
    expect(await redeem('order-1')).toEqual({ ok: false, reason: 'no_discount' })
    expect(await counted()).toEqual([0, {}])
  })

  it('that somebody used under an earlier version is found, and given back', async () => {
    const { promotion } = await create({ perUserCap: 1 })
    const first = await redeem('order-1')
    // Earlier versions waited in these states for the payment, and had a time of their own in the hash.
    const requestHash = await hash({ checkoutId: 'order-1', userId: 'ada', vendorId: null, code: 'WELCOME', holdSeconds: 900, cart: { currency: 'USD', lines } })
    await db.update(promoReservation).set({ state: 'committed', holdSeconds: 900, requestHash })
    expect(await redeem('order-1')).toEqual(first)
    expect([await release('order-1'), (await getPromotion(db, { vendorId: null, promoId: promotion.id }))?.uses]).toEqual([true, 0])
  })
})
