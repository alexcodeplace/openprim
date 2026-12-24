import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import type { Actor } from '@openprim/util/actor'
import { product, pushSchema as pushCatalog } from '@openprim/commerce-catalog'
import { commitStock, inventoryItem, inventorySchema, pushSchema as pushInventory, reserve } from '@openprim/commerce-inventory'
import type { OrderActor } from '@openprim/commerce-orders'
import { system } from '@openprim/util/actor'
import { marketplaceDbSchema } from './schema.js'
import { pushSchema } from './migrate.js'
import { applyAsVendor, approveVendor, suspendVendor } from './vendor.js'
import { createVendorListing, getVendorListing, updateVendorListing, VendorListingValidationError,
  isVendorListingValidationError, type CreateVendorListingInput, type VendorVariantInput } from './listings.js'

const schema = { ...marketplaceDbSchema, ...inventorySchema }
const admin: Actor = system

describe('seller listing composition', () => {
  let db: ReturnType<typeof createPgliteClient<typeof schema>>
  beforeAll(async () => {
    db = createPgliteClient({ schema })
    await pushSchema(db); await pushCatalog(db); await pushInventory(db)
  })
  afterAll(async () => { await db?.$client.close() })
  const item = (sku = 'A', quantityTotal: number | null = 10): VendorVariantInput => ({
    sku, status: 'active', attributes: { size: 'M' }, quantityTotal,
    prices: [{ currency: 'USD', amount: 1000n, priceMode: 'exclusive' }],
  })
  const input = (): CreateVendorListingInput => ({
    product: { kind: 'physical', slug: `listing-${crypto.randomUUID()}`, title: 'Listing', status: 'active' },
    variants: [item()],
  })
  async function seller(status: 'pending' | 'approved' | 'suspended' = 'approved') {
    const actor = { userId: crypto.randomUUID(), capabilities: [] }
    const vendor = await db.transaction(tx => applyAsVendor(tx, { ownerUserId: actor.userId, name: 'Seller' }))
    if (status !== 'pending') await db.transaction(tx => approveVendor(tx, admin, vendor.id))
    if (status === 'suspended') await db.transaction(tx => suspendVendor(tx, admin, vendor.id))
    return { actor, vendorId: vendor.id }
  }
  const create = (actor: Actor, spec = input()) => db.transaction(tx => createVendorListing(tx, actor, spec))

  it('creates a complete product, stable variants and explicit owned stock', async () => {
    const s = await seller(), spec = input()
    spec.variants = [item('A'), item('B', null)]
    const result = await create(s.actor, spec)
    expect(result.product).toMatchObject({ vendorId: s.vendorId, status: 'active', title: 'Listing' })
    expect(result.product.variants).toHaveLength(2)
    expect(result.inventory).toHaveLength(2)
    expect(result.inventory.every(row => row.vendorId === s.vendorId && row.quantitySold === 0)).toBe(true)
    expect(result.inventory.map(row => row.quantityTotal)).toEqual(expect.arrayContaining([10, null]))
    expect(await getVendorListing(db, s.actor, result.product.id)).toEqual(result)
  })

  it('ignores forged seller and create IDs rather than adopting another listing', async () => {
    const a = await seller(), b = await seller(), victim = await create(b.actor), spec = input()
    const malicious = { ...spec, product: { ...spec.product, id: victim.product.id, vendorId: b.vendorId } }
    const own = await create({ ...a.actor, vendorId: b.vendorId } as OrderActor, malicious)
    expect(own.product.id).not.toBe(victim.product.id)
    expect(own.product.vendorId).toBe(a.vendorId)
    expect(own.inventory.every(row => row.vendorId === a.vendorId)).toBe(true)
    expect(await getVendorListing(db, b.actor, victim.product.id)).toEqual(victim)
  })

  it('denies cross-seller reads and writes with the same missing-resource contract', async () => {
    const a = await seller(), b = await seller(), owned = await create(a.actor)
    for (const id of [owned.product.id, crypto.randomUUID(), 'malformed']) {
      await expect(getVendorListing(db, { ...b.actor, vendorId: a.vendorId } as OrderActor, id))
        .rejects.toMatchObject({ code: 'VENDOR_PRODUCT_NOT_FOUND', httpStatus: 404, message: 'vendor product not found' })
      await expect(db.transaction(tx => updateVendorListing(tx, b.actor, id, { patch: { title: 'Stolen' } })))
        .rejects.toMatchObject({ code: 'VENDOR_PRODUCT_NOT_FOUND', httpStatus: 404, message: 'vendor product not found' })
    }
    expect(await getVendorListing(db, a.actor, owned.product.id)).toEqual(owned)
  })

  it('rejects a foreign variant inside an owned product and rolls back metadata edits', async () => {
    const a = await seller(), b = await seller(), own = await create(a.actor), other = await create(b.actor)
    await expect(db.transaction(tx => updateVendorListing(tx, a.actor, own.product.id, {
      patch: { title: 'Should roll back' }, variants: [{ ...item(), id: other.product.variants[0]!.id }],
    }))).rejects.toMatchObject({ code: 'PRODUCT_VALIDATION', field: 'variantId' })
    expect(await getVendorListing(db, a.actor, own.product.id)).toEqual(own)
    expect(await getVendorListing(db, b.actor, other.product.id)).toEqual(other)
  })

  it('rejects pending/suspended writes, permits historical owner reads, and preserves admin review', async () => {
    for (const status of ['pending', 'suspended'] as const) {
      const s = await seller(status), spec = input()
      await expect(create(s.actor, spec)).rejects.toMatchObject({ code: 'VENDOR_STATE' })
      expect(await db.select().from(product).where(eq(product.slug, spec.product.slug))).toEqual([])
    }
    const s = await seller(), owned = await create(s.actor)
    await db.transaction(tx => suspendVendor(tx, admin, s.vendorId))
    expect(await getVendorListing(db, s.actor, owned.product.id)).toEqual(owned)
    await expect(db.transaction(tx => updateVendorListing(tx, s.actor, owned.product.id, { patch: { title: 'No' } })))
      .rejects.toMatchObject({ code: 'VENDOR_STATE' })
    const edited = await db.transaction(tx => updateVendorListing(tx, admin, owned.product.id, { patch: { title: 'Admin review' } }))
    expect(edited.product.title).toBe('Admin review')
    await expect(create(admin)).rejects.toMatchObject({ code: 'VENDOR_NOT_FOUND' })
  })

  it('omitted variant snapshot preserves stock and immutable product identity', async () => {
    const s = await seller(), owned = await create(s.actor)
    const patch = { title: 'Updated', kind: 'digital', vendorId: crypto.randomUUID() }
    const changed = await db.transaction(tx => updateVendorListing(tx, s.actor, owned.product.id, { patch }))
    expect(changed.product).toMatchObject({ title: 'Updated', kind: 'physical', vendorId: s.vendorId })
    expect(changed.product.variants).toEqual(owned.product.variants)
    expect(changed.inventory).toEqual(owned.inventory)
  })

  it('rejects stock below sold and live holds, rolling back the entire composed update', async () => {
    const s = await seller(), owned = await create(s.actor), id = owned.product.variants[0]!.id
    await db.transaction(tx => commitStock(tx, id, 2))
    await db.transaction(tx => reserve(tx, { variantId: id, qty: 3, holderRef: crypto.randomUUID(), now: new Date() }))
    const before = await getVendorListing(db, s.actor, owned.product.id)
    await expect(db.transaction(tx => updateVendorListing(tx, s.actor, owned.product.id, {
      patch: { title: 'Would lose promises' }, variants: [{ ...item('A', 4), prices: [{ currency: 'USD', amount: 9999n, priceMode: 'exclusive' }] }],
    }))).rejects.toMatchObject({ code: 'INVENTORY_VALIDATION' })
    expect(await getVendorListing(db, s.actor, owned.product.id)).toEqual(before)
    const valid = await db.transaction(tx => updateVendorListing(tx, s.actor, owned.product.id, { patch: {}, variants: [item('A', 5)] }))
    expect(valid.inventory).toMatchObject([{ quantityTotal: 5, quantitySold: 2 }])
  })

  it('a caught nested listing failure cannot commit earlier price and product changes', async () => {
    const s = await seller(), before = await create(s.actor), id = before.product.variants[0]!.id
    await db.transaction(tx => reserve(tx, { variantId: id, qty: 3, holderRef: crypto.randomUUID(), now: new Date() }))
    await expect(db.transaction(async tx => {
      try {
        await updateVendorListing(tx, s.actor, before.product.id, {
          patch: { title: 'Must not commit' }, variants: [item('A', 2)],
        })
      } catch { /* Deliberately caught: the db capability must still reject the enclosing transaction. */ }
    })).rejects.toMatchObject({ code: 'INVENTORY_VALIDATION' })
    expect(await getVendorListing(db, s.actor, before.product.id)).toEqual(before)
  })

  it('requires an active priced variant only for active products; archival keeps inventory history', async () => {
    const s = await seller(), spec = input()
    await expect(create(s.actor, { ...spec, variants: [] })).rejects.toMatchObject({ code: 'VENDOR_LISTING_VALIDATION' })
    expect(await db.select().from(product).where(eq(product.slug, spec.product.slug))).toEqual([])
    const draft = await create(s.actor, { ...input(), product: { ...input().product, status: 'draft' }, variants: [] })
    expect(draft.product.variants).toEqual([])
    const own = await create(s.actor)
    await expect(db.transaction(tx => updateVendorListing(tx, s.actor, own.product.id, { patch: {}, variants: [] })))
      .rejects.toMatchObject({ code: 'VENDOR_LISTING_VALIDATION' })
    const archived = await db.transaction(tx => updateVendorListing(tx, s.actor, own.product.id, { patch: { status: 'archived' }, variants: [] }))
    expect(archived.product.variants[0]).toMatchObject({ id: own.product.variants[0]!.id, status: 'archived' })
    expect(archived.inventory).toEqual(own.inventory)
  })

  it('copies actor, product, price and inventory input before the first awaited lock', async () => {
    const s = await seller(), actor: Actor = { ...s.actor }, spec = input()
    const saved = await db.transaction(async tx => {
      const pending = createVendorListing(tx, actor, spec)
      actor.userId = crypto.randomUUID(); actor.capabilities = ['vendors.manage']
      spec.product.title = 'Mutated'; spec.variants[0]!.quantityTotal = 999
      spec.variants[0]!.prices[0]!.amount = 9999n
      return pending
    })
    expect(saved.product).toMatchObject({ title: 'Listing', vendorId: s.vendorId })
    expect(saved.inventory[0]?.quantityTotal).toBe(10)
    expect(saved.product.variants[0]?.prices[0]?.amount).toBe(1000n)
  })

  it('never fabricates missing stock or silently adopts a mismatched stock owner', async () => {
    const s = await seller(), owned = await create(s.actor), id = owned.product.variants[0]!.id
    await db.delete(inventoryItem).where(eq(inventoryItem.variantId, id))
    expect((await getVendorListing(db, s.actor, owned.product.id)).inventory).toEqual([])
    await db.insert(inventoryItem).values({ variantId: id, vendorId: crypto.randomUUID(), quantityTotal: 20 })
    expect((await getVendorListing(db, s.actor, owned.product.id)).inventory).toEqual([])
    await expect(db.transaction(tx => updateVendorListing(tx, s.actor, owned.product.id, { patch: {}, variants: [item()] })))
      .rejects.toMatchObject({ code: 'VENDOR_LISTING_VALIDATION', field: 'inventory.vendorId' })
  })

  it('validates merged dates, data bounds, explicit totals and structural error identity', async () => {
    const s = await seller()
    const bad: CreateVendorListingInput[] = [
      { ...input(), product: { ...input().product, title: ' ' } },
      { ...input(), product: { ...input().product, description: 'a'.repeat(65537) } },
      { ...input(), product: { ...input().product, tags: [''] } },
      { ...input(), product: { ...input().product, media: [{ key: 'https://example.test/signed?secret=1' }] } },
      { ...input(), variants: [item('A', -1)] }, { ...input(), variants: [item('A', 2147483648)] },
    ]
    for (const value of bad) await expect(create(s.actor, value)).rejects.toMatchObject({ code: 'VENDOR_LISTING_VALIDATION' })
    const spec = input(); spec.product.availableFrom = new Date('2026-10-01T00:00:00Z')
    const own = await create(s.actor, spec)
    await expect(db.transaction(tx => updateVendorListing(tx, s.actor, own.product.id, { patch: { availableUntil: new Date('2026-09-01T00:00:00Z') } })))
      .rejects.toMatchObject({ code: 'VENDOR_LISTING_VALIDATION', field: 'availability' })
    const error = new VendorListingValidationError('quantityTotal')
    expect(isVendorListingValidationError(error)).toBe(true)
    expect(isVendorListingValidationError({ name: error.name, code: error.code, field: 'quantityTotal', httpStatus: 422 })).toBe(true)
    expect(isVendorListingValidationError(null)).toBe(false)
    expect(isVendorListingValidationError({ code: 'WRONG' })).toBe(false)
  })
})
