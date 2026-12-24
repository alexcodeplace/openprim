import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { withTransactionIdentity, type TransactionalDatabase } from '@openprim/db'
import { applyAsVendor, approveVendor, suspendVendor, pushSchema as pushMarketplace } from './index.js'
import { createVendorListing, getVendorListing, updateVendorListing, marketplaceListingDbSchema, type MarketplaceListingDbSchema } from './listings.js'
import { pushSchema as pushInventory, reserve } from '@openprim/commerce-inventory'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'
import { pushSchema as pushCatalog } from '@openprim/commerce-catalog'
import { system } from '@openprim/util/actor'

function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done }); return { promise, resolve } }

// Marketplace-owned regression; public-entrypoint composition is independently covered by the mandatory listings smoke.
describe('seller listing real PostgreSQL serialization', () => {
  let pg: Awaited<ReturnType<typeof startNativeProofDatabase<MarketplaceListingDbSchema>>>
  let db: TransactionalDatabase<MarketplaceListingDbSchema>
  beforeAll(async () => {
    pg = await startNativeProofDatabase(marketplaceListingDbSchema, async database => { await pushCatalog(database) })
    db = withTransactionIdentity(drizzle(pg.pool, { schema: marketplaceListingDbSchema })) as unknown as TransactionalDatabase<MarketplaceListingDbSchema>
    await pushMarketplace(db); await pushInventory(db)
  }, 120_000)
  afterAll(async () => { await pg?.stop() }, 30_000)
  async function seed() {
    const actor = { userId: crypto.randomUUID(), capabilities: [] }
    const vendor = await db.transaction(tx => applyAsVendor(tx, { ownerUserId: actor.userId, name: 'Seller' }))
    await db.transaction(tx => approveVendor(tx, system, vendor.id))
    const listing = await db.transaction(tx => createVendorListing(tx, actor, {
      product: { kind: 'physical', slug: `seller-${crypto.randomUUID()}`, title: 'Original', status: 'active' },
      variants: [{ sku: 'A', status: 'active', attributes: {}, quantityTotal: 10,
        prices: [{ currency: 'USD', amount: 1000n, priceMode: 'exclusive' }] }],
    }))
    return { actor, vendor, listing }
  }
  async function assertBlocked(pid: number, blocker: number) {
    await vi.waitFor(async () => {
      const result = await pg.pool.query<{ blockers: number[] }>('SELECT pg_blocking_pids($1) AS blockers', [pid])
      expect(result.rows[0]?.blockers).toContain(blocker)
    }, { timeout: 5000, interval: 10 })
  }
  it('a waiting seller edit observes committed suspension before any mutation', async () => {
    const f = await seed(), ready = deferred(), release = deferred(), started = deferred()
    let pidA = 0, pidB = 0
    const first = db.transaction(async tx => {
      pidA = (await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`))[0]!.pid
      await suspendVendor(tx, system, f.vendor.id)
      ready.resolve(); await release.promise
    })
    let second: Promise<{ ok: boolean; error?: unknown }> | undefined
    try {
      await Promise.race([ready.promise, first.then(() => { throw new Error('writer finished before ready') })])
      second = db.transaction(async tx => {
        pidB = (await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`))[0]!.pid
        started.resolve()
        await updateVendorListing(tx, f.actor, f.listing.product.id, { patch: { title: 'Forbidden' } })
      }).then(() => ({ ok: true }), error => ({ ok: false, error }))
      await Promise.race([started.promise, second.then(() => { throw new Error('writer finished before start') })])
      await assertBlocked(pidB, pidA)
      release.resolve(); await first
      expect(await second).toMatchObject({ ok: false, error: { code: 'VENDOR_STATE' } })
      expect(await getVendorListing(db, f.actor, f.listing.product.id)).toEqual(f.listing)
    } finally { release.resolve(); await Promise.allSettled([first, ...(second ? [second] : [])]) }
  })
  it('a committed buyer hold makes a conflicting whole-listing edit roll back', async () => {
    const f = await seed(), ready = deferred(), release = deferred(), started = deferred()
    let pidA = 0, pidB = 0
    const variantId = f.listing.product.variants[0]!.id
    const first = db.transaction(async tx => {
      pidA = (await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`))[0]!.pid
      await reserve(tx, { variantId, qty: 5, holderRef: crypto.randomUUID(), now: new Date() })
      ready.resolve(); await release.promise
    })
    let second: Promise<{ ok: boolean; error?: unknown }> | undefined
    try {
      await Promise.race([ready.promise, first.then(() => { throw new Error('writer finished before ready') })])
      second = db.transaction(async tx => {
        pidB = (await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`))[0]!.pid
        started.resolve()
        await updateVendorListing(tx, f.actor, f.listing.product.id, { patch: { title: 'Should roll back' },
          variants: [{ sku: 'A', status: 'active', attributes: {}, quantityTotal: 4,
            prices: [{ currency: 'USD', amount: 9000n, priceMode: 'exclusive' }] }],
        })
      }).then(() => ({ ok: true }), error => ({ ok: false, error }))
      await Promise.race([started.promise, second.then(() => { throw new Error('writer finished before start') })])
      await assertBlocked(pidB, pidA)
      release.resolve(); await first
      expect(await second).toMatchObject({ ok: false, error: { code: 'INVENTORY_VALIDATION', field: 'quantityTotal' } })
      expect(await getVendorListing(db, f.actor, f.listing.product.id)).toEqual(f.listing)
    } finally { release.resolve(); await Promise.allSettled([first, ...(second ? [second] : [])]) }
  })
})
