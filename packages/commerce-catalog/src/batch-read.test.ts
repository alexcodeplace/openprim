import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { sql } from 'drizzle-orm'
import { pglite } from '@openprim/db/pglite'
import { catalogSchema, product, variant, variantPrice } from './schema.js'
import { pushSchema } from './migrate.js'
import { getProductsByIds, getProductById } from './index.js'
import { isProductValidationError } from './errors.js'

let db: ReturnType<typeof pglite<typeof catalogSchema>>
const NOW = new Date('2026-09-27T12:00:00.000Z')
beforeAll(async () => { db = pglite(catalogSchema); await pushSchema(db) })
beforeEach(async () => { await db.execute(sql`TRUNCATE product CASCADE`) })
afterAll(async () => { await db?.$client.close() })
async function make(status: 'active' | 'draft' = 'active', vendorId: string | null = null) {
  const id = crypto.randomUUID()
  await db.insert(product).values({ id, kind: 'physical', slug: `product-${id}`, title: 'Original', status, vendorId })
  const active = crypto.randomUUID(), archived = crypto.randomUUID()
  await db.insert(variant).values([{ id: active, productId: id, sku: `a-${id}`, status: 'active', attributes: {} },
    { id: archived, productId: id, sku: `z-${id}`, status: 'archived', attributes: {} }])
  await db.insert(variantPrice).values([{ variantId: active, currency: 'USD', amount: 1200n, priceMode: 'exclusive' },
    { variantId: active, currency: 'EUR', amount: 1100n, priceMode: 'inclusive' }])
  return id
}
describe('bounded original catalog batch read', () => {
  it('returns original native public/admin shapes in requested order without per-product hydration', async () => {
    const first = await make(), second = await make(), draft = await make('draft')
    const publicOriginal = [await getProductById(db, second, { audience: 'public' }), await getProductById(db, first, { audience: 'public' })]
    const selected = vi.spyOn(db, 'select')
    try {
      expect(await getProductsByIds(db, [second, draft, first, crypto.randomUUID()], { audience: 'public' })).toEqual(publicOriginal)
      expect(selected).toHaveBeenCalledTimes(3)
    } finally { selected.mockRestore() }
    const admin = await getProductsByIds(db, [draft, first], { audience: 'admin' })
    expect(admin[0]).toEqual(await getProductById(db, draft, { audience: 'admin' }))
    expect(admin[0]?.variants).toHaveLength(2)
    expect(publicOriginal[0]?.variants).toHaveLength(1)
    expect(publicOriginal[0]?.variants[0]?.prices).toHaveLength(2)
  })
  it('reuses actual publication windows and vendor scope instead of trusting requested IDs', async () => {
    const own = crypto.randomUUID(), other = crypto.randomUUID(), a = await make('active', own), b = await make('active', other)
    await db.execute(sql`UPDATE product SET available_from=${new Date(NOW.getTime() + 1)} WHERE id=${b}::uuid`)
    expect((await getProductsByIds(db, [b,a], { audience: 'public', now: NOW })).map(item => item.id)).toEqual([a])
    expect(await getProductsByIds(db, [a], { audience: 'public', vendorId: other, now: NOW })).toEqual([])
    expect((await getProductsByIds(db, [b], { audience: 'admin', vendorId: other })).map(item => item.id)).toEqual([b])
    await db.execute(sql`UPDATE product SET available_until=${NOW} WHERE id=${a}::uuid`)
    expect(await getProductsByIds(db, [a], { audience: 'public', now: NOW })).toEqual([])
  })
  it('copies UUIDs, dates and explicit audience before the first await', async () => {
    const id = await make(), excluded = await make('draft'), ids = [id]
    const options = { audience: 'public' as 'public' | 'admin', now: new Date(NOW) }
    const result = getProductsByIds(db, ids, options)
    ids[0] = excluded; options.audience = 'admin'; options.now.setUTCFullYear(1)
    expect((await result).map(item => item.id)).toEqual([id])
  })
  it('valid empty input performs no queries but never excuses malformed audience', async () => {
    const selected = vi.spyOn(db, 'select')
    try {
      expect(await getProductsByIds(db, [], { audience: 'public' })).toEqual([])
      expect(selected).not.toHaveBeenCalled()
      await expect(getProductsByIds(db, [], { audience: 'missing' as 'public' })).rejects.toSatisfy(isProductValidationError)
      expect(selected).not.toHaveBeenCalled()
    } finally { selected.mockRestore() }
  })
  it('refuses sparse, duplicate, oversized and noncanonical optional fields before read side effects', async () => {
    const id = await make()
    for (const ids of [[id,id], ['not-an-id'], new Array<string>(1), Array.from({ length: 257 }, () => crypto.randomUUID())]) {
      await expect(getProductsByIds(db, ids, { audience: 'public' })).rejects.toSatisfy(isProductValidationError)
    }
    for (const options of [{ audience: 'public' as const, vendorId: '' }, { audience: 'public' as const, now: new Date('invalid') },
      { audience: 'public' as const, isAdmin: true }]) {
      await expect(getProductsByIds(db, [id], options)).rejects.toSatisfy(isProductValidationError)
    }
  })
})
