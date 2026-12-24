import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { startPg } from './pg-harness.js'
import { reserve } from './reserve.js'
import { setInventory } from './set-inventory.js'
import { setOwnedInventory } from './ownership.js'

function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done }); return { promise, resolve } }

describe('owner-bound inventory real PostgreSQL races', () => {
  let pg: Awaited<ReturnType<typeof startPg>>
  beforeAll(async () => { pg = await startPg() }, 120_000)
  afterAll(async () => { await pg?.stop() }, 30_000)
  async function blocked(pid: number, blocker: number) {
    await vi.waitFor(async () => {
      const result = await pg.pool.query<{ blockers: number[] }>('SELECT pg_blocking_pids($1) AS blockers', [pid])
      expect(result.rows[0]?.blockers).toContain(blocker)
    }, { timeout: 5000, interval: 10 })
  }
  it('competing missing-row creator cannot have its ownership overwritten', async () => {
    const variantId = crypto.randomUUID(), ready = deferred(), release = deferred(), started = deferred()
    let pidA = 0, pidB = 0
    const first = pg.db.transaction(async tx => {
      pidA = (await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`))[0]!.pid
      await setInventory(tx, { variantId, vendorId: 'seller-a', quantityTotal: 7 })
      ready.resolve(); await release.promise
    })
    let second: Promise<{ ok: boolean; error?: unknown }> | undefined
    try {
      await Promise.race([ready.promise, first.then(() => { throw new Error('first writer finished before ready') })])
      second = pg.db.transaction(async tx => {
        pidB = (await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`))[0]!.pid
        started.resolve()
        await setOwnedInventory(tx, { variantId, vendorId: 'seller-b', quantityTotal: 99 })
      }).then(() => ({ ok: true }), error => ({ ok: false, error }))
      await started.promise; await blocked(pidB, pidA)
      release.resolve(); await first
      expect(await second).toMatchObject({ ok: false, error: { code: 'INVENTORY_VALIDATION', field: 'vendorId' } })
      expect((await pg.pool.query('SELECT vendor_id, quantity_total FROM inventory_item WHERE sku_id=$1', [variantId])).rows)
        .toEqual([{ vendor_id: 'seller-a', quantity_total: 7 }])
    } finally { release.resolve(); await Promise.allSettled([first, ...(second ? [second] : [])]) }
  })
  it('sees a concurrently committed reservation before lowering the same owner total', async () => {
    const variantId = crypto.randomUUID(), ready = deferred(), release = deferred(), started = deferred()
    await pg.db.transaction(tx => setOwnedInventory(tx, { variantId, vendorId: 'seller-a', quantityTotal: 10 }))
    let pidA = 0, pidB = 0
    const first = pg.db.transaction(async tx => {
      pidA = (await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`))[0]!.pid
      await reserve(tx, { variantId, qty: 5, holderRef: 'buyer', now: new Date() })
      ready.resolve(); await release.promise
    })
    let second: Promise<{ ok: boolean; error?: unknown }> | undefined
    try {
      await Promise.race([ready.promise, first.then(() => { throw new Error('first writer finished before ready') })])
      second = pg.db.transaction(async tx => {
        pidB = (await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`))[0]!.pid
        started.resolve()
        await setOwnedInventory(tx, { variantId, vendorId: 'seller-a', quantityTotal: 4 })
      }).then(() => ({ ok: true }), error => ({ ok: false, error }))
      await started.promise; await blocked(pidB, pidA)
      release.resolve(); await first
      expect(await second).toMatchObject({ ok: false, error: { code: 'INVENTORY_VALIDATION', field: 'quantityTotal' } })
      expect((await pg.pool.query('SELECT quantity_total FROM inventory_item WHERE sku_id=$1', [variantId])).rows)
        .toEqual([{ quantity_total: 10 }])
    } finally { release.resolve(); await Promise.allSettled([first, ...(second ? [second] : [])]) }
  })
})
