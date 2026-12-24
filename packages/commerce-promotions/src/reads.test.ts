import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import { pushSchema } from './migrate.js'
import { getPromotion, listPromotions } from './reads.js'
import { promo, promotionsSchema } from './schema.js'

const row = { code: 'SAVE10', kind: 'percentage', valueBps: 1000, scope: { kind: 'all' }, eligibility: {}, funder: 'platform', vendorId: null } as const

async function open() {
  const db = createPgliteClient({ schema: promotionsSchema })
  await pushSchema(db)
  const add = async (over: Partial<typeof promo.$inferInsert> = {}) => (await db.insert(promo).values({ ...row, ...over }).returning())[0]!
  return { db, add }
}

describe('reading promotions', () => {
  it('has every field as it was saved, and leaves out the empty ones', async () => {
    const { db, add } = await open()
    const big = 9_007_199_254_740_993n
    const read = async (over: Partial<typeof promo.$inferInsert>) => {
      const { id, vendorId } = await add(over)
      return (await getPromotion(db, { promoId: id, vendorId }))?.promotion
    }
    expect(await read({ code: 'BOGO', kind: 'bogo', valueBps: null, bogoBuyQty: 2, bogoGetQty: 1 })).toMatchObject({ bogo: { buyQty: 2, getQty: 1 } })
    const fixed = await read({ code: 'FIXED', kind: 'fixed', valueBps: null, valueAmount: big, currency: 'USD', minOrderAmount: 50_000n })
    expect(fixed).toMatchObject({ valueAmount: big, minOrderAmount: 50_000n })
    expect(fixed).not.toHaveProperty('percent')
    expect((await read({ code: 'HALF', valueBps: 1250 }))?.percent).toBe(12.5)
    expect(await read({ code: 'CAP', currency: 'USD', maxDiscountAmount: 2_500n, maxOrderAmount: 20_000n, maxUses: 3, perUserCap: 1 }))
      .toMatchObject({ maxDiscountAmount: 2_500n, maxOrderAmount: 20_000n, maxUses: 3, perUserCap: 1 })
  })

  it('lets the shop and a vendor have the same code, but nobody have it twice', async () => {
    const { db, add } = await open()
    const [shops, vendors] = [await add(), await add({ vendorId: 'vendor-1', funder: 'vendor' })]
    await expect(add()).rejects.toThrow()
    await expect(add({ vendorId: 'vendor-1', funder: 'vendor' })).rejects.toThrow()
    expect((await listPromotions(db, { vendorId: null })).items.map(({ promotion }) => promotion.id)).toEqual([shops.id])
    expect((await listPromotions(db, { vendorId: 'vendor-1' })).items.map(({ promotion }) => promotion.id)).toEqual([vendors.id])
    expect(await getPromotion(db, { promoId: vendors.id, vendorId: null })).toBeNull()
  })

  it('goes through all pages, also when many promotions were made at the same moment', async () => {
    const { db } = await open()
    await db.insert(promo).values(Array.from({ length: 7 }, (_, number) => ({ ...row, code: `CODE-${number}` })))
    // Some in the same microsecond, and the others in the same millisecond.
    await db.execute(sql`UPDATE promo SET created_at = '2026-01-01T00:00:00.123Z'::timestamptz + (right(code, 1)::int / 2) * interval '1 microsecond'`)
    const seen: string[] = []
    let cursor: string | null = null
    do {
      const page: Awaited<ReturnType<typeof listPromotions>> = await listPromotions(db, { vendorId: null }, { limit: 3, cursor })
      seen.push(...page.items.map(({ promotion }) => promotion.code))
      cursor = page.nextCursor
    } while (cursor)
    expect([seen.length, new Set(seen).size]).toEqual([7, 7])
    for (const wrong of ['', 'page-2', '0000-01-01T00:00:00.000Z|11111111-1111-4111-8111-111111111111']) {
      await expect(listPromotions(db, { vendorId: null }, { cursor: wrong })).rejects.toMatchObject({ code: 'PROMOTION_INVALID_INPUT', field: 'cursor' })
    }
  })
})
