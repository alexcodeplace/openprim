import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { and, eq, sql } from 'drizzle-orm'
import { integer, pgTable, text, uuid } from 'drizzle-orm/pg-core'
import { createPgliteClient } from '@openprim/db/pglite'
import { isTransactionCapabilityError, type PostgresTransaction } from '@openprim/db'
import { consume, getAvailability, inventoryItem, inventorySchema, pushSchema, release, reserve, setInventory, stockReservation,
  sweepStaleReservations } from '@openprim/commerce-inventory'
import { commitStockReservation, reconcileStockReservation, getStockReservation,
  StockReservationError, isStockReservationError, type StockCommitmentReader, type StockReservationTarget,
} from './commitments.js'

const checkout = pgTable('stock_test_checkout', { id: text('id').primaryKey(), state: text('state').notNull() })
const sourceLine = pgTable('stock_test_line', { reservationId: uuid('reservation_id').primaryKey(), holderRef: text('holder_ref').notNull(), variantId: uuid('sku_id').notNull(), qty: integer('qty').notNull() })
const schema = { ...inventorySchema, checkout, sourceLine }
type Schema = typeof schema
let db: ReturnType<typeof createPgliteClient<Schema>>
const source: StockCommitmentReader<Schema> = {
  async readCommitment(tx, target) {
    const [parent] = await tx.select().from(checkout).where(eq(checkout.id, target.holderRef)).for('update')
    if (!parent) return null
    const [line] = await tx.select().from(sourceLine).where(and(eq(sourceLine.reservationId, target.reservationId), eq(sourceLine.holderRef, parent.id))).for('update')
    return line ? { ...line, state: parent.state as 'draft' | 'committed' | 'paid' | 'cancelled' | 'unknown' } : null
  },
}
async function held(holderRef = 'checkout-one', options: { total?: number | null; qty?: number; now?: Date; ttlMs?: number } = {}) {
  const variantId = crypto.randomUUID()
  return db.transaction(async tx => {
    await setInventory(tx, { variantId, quantityTotal: options.total === undefined ? 2 : options.total })
    const { reservationId } = await reserve(tx, { variantId, qty: options.qty ?? 1, holderRef, now: options.now ?? new Date(), ttlMs: options.ttlMs ?? 300000 })
    await tx.insert(checkout).values({ id: holderRef, state: 'draft' })
    await tx.insert(sourceLine).values({ reservationId, holderRef, variantId, qty: options.qty ?? 1 })
    return { reservationId, holderRef, variantId }
  })
}
const commit = (target: StockReservationTarget) => db.transaction(async tx => {
  await source.readCommitment(tx, target)
  await tx.update(checkout).set({ state: 'committed' }).where(eq(checkout.id, target.holderRef))
  return commitStockReservation<Schema>(tx, source, target)
})
const resolve = (target: StockReservationTarget, state: string) => db.transaction(async tx => {
  await source.readCommitment(tx, target)
  await tx.update(checkout).set({ state }).where(eq(checkout.id, target.holderRef))
  return reconcileStockReservation<Schema>(tx, source, target)
})
async function sold(variantId: string) { return (await db.select().from(inventoryItem).where(eq(inventoryItem.variantId, variantId)))[0]?.quantitySold }

beforeAll(async () => {
  db = createPgliteClient({ schema })
  await pushSchema(db)
  await db.execute(sql`CREATE TABLE stock_test_checkout(id text PRIMARY KEY, state text NOT NULL)`)
  await db.execute(sql`CREATE TABLE stock_test_line(reservation_id uuid PRIMARY KEY, holder_ref text NOT NULL, sku_id uuid NOT NULL, qty integer NOT NULL)`)
})
beforeEach(async () => { await db.execute(sql`TRUNCATE stock_test_line, stock_test_checkout, stock_reservation, inventory_item`) })
afterAll(async () => { await db?.$client.close() })

describe('inventory payment commitments', () => {
  it('commits the original hold once and keeps its exact deadline and quantity on replay', async () => {
    const target = await held()
    const before = await getStockReservation<Schema>(db, target)
    expect(before).toMatchObject({ variantId: target.variantId, qty: 1, committedAt: null, consumedAt: null, releasedAt: null })
    const committed = await commit(target)
    expect(committed.committedAt).toBeInstanceOf(Date)
    expect(committed.expiresAt).toEqual(before?.expiresAt)
    expect(await db.transaction(tx => commitStockReservation<Schema>(tx, source, target))).toEqual(committed)
    expect(await getAvailability(db, target.variantId)).toBe(1)
    expect(await sold(target.variantId)).toBe(0)
  })

  it('protects an unresolved committed hold while ordinary expired quotes are released by the same sweep', async () => {
    const protectedTarget = await held('protected')
    const ordinaryTarget = await held('ordinary')
    await commit(protectedTarget)
    const future = new Date(Date.now() + 600000)
    expect(await sweepStaleReservations(db, future)).toEqual({ released: 1 })
    expect((await getStockReservation(db, protectedTarget))?.releasedAt).toBeNull()
    expect((await getStockReservation(db, ordinaryTarget))?.releasedAt).toBeInstanceOf(Date)
    expect(await getAvailability(db, protectedTarget.variantId)).toBe(1)
    expect(await getAvailability(db, ordinaryTarget.variantId)).toBe(2)
    expect((await resolve(protectedTarget, 'unknown')).releasedAt).toBeNull()
  })

  it('refuses legacy release and consume on a commitment without freeing or double-counting stock', async () => {
    const target = await held()
    const committed = await commit(target)
    await expect(db.transaction(tx => release(tx, target.reservationId))).rejects.toMatchObject({ code: 'STOCK_RESERVATION_COMMITMENT_REQUIRED' })
    await expect(db.transaction(tx => consume(tx, target.reservationId))).rejects.toMatchObject({ code: 'STOCK_RESERVATION_COMMITMENT_REQUIRED' })
    expect(await getStockReservation(db, target)).toEqual(committed)
    expect(await sold(target.variantId)).toBe(0)
    expect(await getAvailability(db, target.variantId)).toBe(1)
  })

  it('consumes an actual paid commitment once and keeps capacity accounting exact', async () => {
    const target = await held()
    await commit(target)
    const paid = await resolve(target, 'paid')
    expect(paid.consumedAt).toBeInstanceOf(Date)
    expect(paid.releasedAt).toBeNull()
    expect(await resolve(target, 'paid')).toEqual(paid)
    expect(await db.transaction(tx => commitStockReservation<Schema>(tx, source, target))).toEqual(paid)
    expect(await sold(target.variantId)).toBe(1)
    expect(await getAvailability(db, target.variantId)).toBe(1)
    expect(await sweepStaleReservations(db, new Date(Date.now() + 600000))).toEqual({ released: 0 })
    await expect(resolve(target, 'cancelled')).rejects.toMatchObject({ code: 'STOCK_RESERVATION_INVALID_STATE' })
    expect(await sold(target.variantId)).toBe(1)
  })

  it('releases a definitive cancellation once, without consuming or erasing commitment history', async () => {
    const target = await held()
    const committed = await commit(target)
    const cancelled = await resolve(target, 'cancelled')
    expect(cancelled.releasedAt).toBeInstanceOf(Date)
    expect(cancelled.committedAt).toEqual(committed.committedAt)
    expect(cancelled.consumedAt).toBeNull()
    expect(await resolve(target, 'cancelled')).toEqual(cancelled)
    expect(await getAvailability(db, target.variantId)).toBe(2)
    expect(await sold(target.variantId)).toBe(0)
    await expect(resolve(target, 'paid')).rejects.toMatchObject({ code: 'STOCK_RESERVATION_INVALID_STATE' })
    await expect(commit(target)).rejects.toMatchObject({ code: 'STOCK_RESERVATION_INVALID_STATE' })
  })

  it('rejects an expired first commitment and rolls back the surrounding source transition', async () => {
    const target = await held('expired', { now: new Date(Date.now() - 60000), ttlMs: 1 })
    await expect(commit(target)).rejects.toMatchObject({ code: 'STOCK_RESERVATION_INVALID_STATE' })
    expect((await db.select().from(checkout).where(eq(checkout.id, target.holderRef)))[0]?.state).toBe('draft')
    expect((await getStockReservation(db, target))?.committedAt).toBeNull()
    expect((await resolve(target, 'draft')).releasedAt).toBeInstanceOf(Date)
    expect(await getAvailability(db, target.variantId)).toBe(2)
  })

  it('retains unexpired draft holds but refuses unknown or paid source without a durable commitment', async () => {
    const target = await held()
    const original = await getStockReservation(db, target)
    expect(await resolve(target, 'draft')).toEqual(original)
    for (const state of ['unknown', 'committed', 'paid']) {
      await expect(resolve(target, state)).rejects.toMatchObject({ code: 'STOCK_RESERVATION_INVALID_STATE' })
    }
    expect(await getStockReservation(db, target)).toEqual(original)
    expect((await resolve(target, 'cancelled')).releasedAt).toBeInstanceOf(Date)
  })

  it('does not turn a previously committed source back into an expirable draft', async () => {
    const target = await held()
    const original = await commit(target)
    await expect(resolve(target, 'draft')).rejects.toMatchObject({ code: 'STOCK_RESERVATION_INVALID_STATE' })
    expect(await getStockReservation(db, target)).toEqual(original)
    expect((await db.select().from(checkout).where(eq(checkout.id, target.holderRef)))[0]?.state).toBe('committed')
  })

  it('keeps existing unlimited inventory tracking without using missing stock as unlimited', async () => {
    const target = await held('unlimited', { total: null, qty: 3 })
    await commit(target)
    expect((await resolve(target, 'paid')).consumedAt).toBeInstanceOf(Date)
    expect(await sold(target.variantId)).toBe(3)
    expect(await getAvailability(db, target.variantId)).toBeNull()
  })

  it('enforces holder identity in reads and before protected mutation', async () => {
    const target = await held()
    const wrong = { ...target, holderRef: 'other-checkout' }
    expect(await getStockReservation(db, wrong)).toBeNull()
    await expect(db.transaction(tx => commitStockReservation<Schema>(tx, source, wrong))).rejects.toMatchObject({ code: 'STOCK_RESERVATION_NOT_FOUND' })
    await expect(db.transaction(tx => reconcileStockReservation<Schema>(tx, source, wrong))).rejects.toMatchObject({ code: 'STOCK_RESERVATION_NOT_FOUND' })
    expect((await getStockReservation(db, target))?.committedAt).toBeNull()
  })

  it('rejects an authoritative source which disagrees with the original quantity or SKU', async () => {
    const target = await held()
    await db.update(sourceLine).set({ qty: 2 }).where(eq(sourceLine.reservationId, target.reservationId))
    await expect(commit(target)).rejects.toMatchObject({ code: 'STOCK_RESERVATION_CONFLICT' })
    await db.update(sourceLine).set({ qty: 1, variantId: crypto.randomUUID() }).where(eq(sourceLine.reservationId, target.reservationId))
    await expect(commit(target)).rejects.toMatchObject({ code: 'STOCK_RESERVATION_CONFLICT' })
    expect(await sold(target.variantId)).toBe(0)
    expect((await getStockReservation(db, target))?.committedAt).toBeNull()
  })

  it('copies caller and callback target identities before awaits', async () => {
    const original = await held()
    await db.update(checkout).set({ state: 'committed' }).where(eq(checkout.id, original.holderRef))
    const input = { ...original }
    const mutating: StockCommitmentReader<Schema> = {
      async readCommitment(tx, provided) {
        const result = await source.readCommitment(tx, provided)
        provided.holderRef = 'mutated-callback'; input.holderRef = 'mutated-caller'
        return result
      },
    }
    const committed = await db.transaction(tx => commitStockReservation<Schema>(tx, mutating, input))
    expect(committed.holderRef).toBe(original.holderRef)
    expect((await getStockReservation(db, original))?.committedAt).toBeInstanceOf(Date)
  })

  it('rejects missing inventory backing rather than recording an unbacked sale', async () => {
    const target = await held()
    await db.delete(inventoryItem).where(eq(inventoryItem.variantId, target.variantId))
    await expect(commit(target)).rejects.toMatchObject({ code: 'STOCK_RESERVATION_INTEGRITY' })
    await expect(db.transaction(tx => consume(tx, target.reservationId))).rejects.toMatchObject({ code: 'STOCK_RESERVATION_INTEGRITY' })
    expect((await getStockReservation(db, target))?.consumedAt).toBeNull()
  })

  it.each(['committed_at', 'consumed_at', 'released_at'])('rolls back a silent rejected %s mark and source state', async field => {
    const target = await held()
    if (field !== 'committed_at') await commit(target)
    const before = await getStockReservation(db, target)
    await db.execute(sql.raw(`CREATE FUNCTION refuse_stock_mark() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.${field} IS NOT NULL AND OLD.${field} IS NULL THEN RETURN NULL; END IF; RETURN NEW; END $$`))
    await db.execute(sql`CREATE TRIGGER refuse_stock_mark BEFORE UPDATE ON stock_reservation FOR EACH ROW EXECUTE FUNCTION refuse_stock_mark()`)
    try {
      const attempt = field === 'committed_at' ? commit(target) : resolve(target, field === 'consumed_at' ? 'paid' : 'cancelled')
      await expect(attempt).rejects.toMatchObject({ code: 'STOCK_RESERVATION_INTEGRITY' })
      expect(await getStockReservation(db, target)).toEqual(before)
      expect(await sold(target.variantId)).toBe(0)
      expect((await db.select().from(checkout).where(eq(checkout.id, target.holderRef)))[0]?.state).toBe(field === 'committed_at' ? 'draft' : 'committed')
    } finally {
      await db.execute(sql`DROP TRIGGER refuse_stock_mark ON stock_reservation`)
      await db.execute(sql`DROP FUNCTION refuse_stock_mark()`)
    }
  })

  it('refuses a trigger-modified original reservation instead of committing different stock', async () => {
    const target = await held()
    await db.execute(sql`CREATE FUNCTION alter_commit_quantity() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.committed_at IS NOT NULL AND OLD.committed_at IS NULL THEN NEW.qty := NEW.qty + 1; END IF; RETURN NEW; END $$`)
    await db.execute(sql`CREATE TRIGGER alter_commit_quantity BEFORE UPDATE ON stock_reservation FOR EACH ROW EXECUTE FUNCTION alter_commit_quantity()`)
    try {
      await expect(commit(target)).rejects.toMatchObject({ code: 'STOCK_RESERVATION_INTEGRITY' })
      expect(await getStockReservation(db, target)).toMatchObject({ qty: 1, committedAt: null })
      expect((await db.select().from(checkout).where(eq(checkout.id, target.holderRef)))[0]?.state).toBe('draft')
    } finally {
      await db.execute(sql`DROP TRIGGER alter_commit_quantity ON stock_reservation`)
      await db.execute(sql`DROP FUNCTION alter_commit_quantity()`)
    }
  })

  it('rejects malformed and foreign source evidence without trusting a caller-shaped state', async () => {
    const target = await held()
    const invalidSource: StockCommitmentReader<Schema> = { async readCommitment() { return { ...target, qty: 0, state: 'committed' } } }
    await expect(db.transaction(tx => commitStockReservation<Schema>(tx, invalidSource, target)))
      .rejects.toMatchObject({ code: 'STOCK_RESERVATION_INTEGRITY' })
    const foreignSource: StockCommitmentReader<Schema> = { async readCommitment() { return { ...target, holderRef: 'foreign', qty: 1, state: 'committed' } } }
    await expect(db.transaction(tx => commitStockReservation<Schema>(tx, foreignSource, target)))
      .rejects.toMatchObject({ code: 'STOCK_RESERVATION_NOT_FOUND' })
    expect((await getStockReservation(db, target))?.committedAt).toBeNull()
  })

  it('fails atomically if the sold-counter update is suppressed', async () => {
    const target = await held()
    await commit(target)
    await db.execute(sql`CREATE FUNCTION refuse_stock_sale() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$`)
    await db.execute(sql`CREATE TRIGGER refuse_stock_sale BEFORE UPDATE ON inventory_item FOR EACH ROW EXECUTE FUNCTION refuse_stock_sale()`)
    try {
      await expect(resolve(target, 'paid')).rejects.toMatchObject({ code: 'STOCK_RESERVATION_INTEGRITY' })
      expect((await getStockReservation(db, target))?.consumedAt).toBeNull()
      expect(await sold(target.variantId)).toBe(0)
    } finally {
      await db.execute(sql`DROP TRIGGER refuse_stock_sale ON inventory_item`)
      await db.execute(sql`DROP FUNCTION refuse_stock_sale()`)
    }
    expect((await resolve(target, 'paid')).consumedAt).toBeInstanceOf(Date)
    expect(await sold(target.variantId)).toBe(1)
  })

  it('preserves uncommitted legacy consumption, release and original rows across repeated upgrades', async () => {
    const consumed = await held('legacy-consume')
    const released = await held('legacy-release')
    expect(await db.transaction(tx => consume(tx, consumed.reservationId))).toBe(true)
    expect(await db.transaction(tx => consume(tx, consumed.reservationId))).toBe(false)
    await db.transaction(tx => release(tx, released.reservationId))
    await db.transaction(tx => release(tx, released.reservationId))
    const snapshots = [await getStockReservation(db, consumed), await getStockReservation(db, released)]
    await pushSchema(db); await pushSchema(db)
    expect([await getStockReservation(db, consumed), await getStockReservation(db, released)]).toEqual(snapshots)
    expect(await sold(consumed.variantId)).toBe(1)
    expect(await sold(released.variantId)).toBe(0)
    const absent = crypto.randomUUID()
    expect(await db.transaction(tx => consume(tx, absent))).toBe(false)
    await db.transaction(tx => release(tx, absent))
  })

  it('validates actual transaction capabilities and structural errors without permissive casts at runtime', async () => {
    const target = await held()
    await expect(commitStockReservation(db as unknown as PostgresTransaction<Schema>, source, target)).rejects.toSatisfy(isTransactionCapabilityError)
    await expect(reconcileStockReservation(db as unknown as PostgresTransaction<Schema>, source, target)).rejects.toSatisfy(isTransactionCapabilityError)
    let expired!: PostgresTransaction<Schema>
    await db.transaction(async tx => { expired = tx })
    await expect(commitStockReservation(expired, source, target)).rejects.toSatisfy(isTransactionCapabilityError)
    await expect(getStockReservation(db, { ...target, holderRef: '' })).rejects.toMatchObject({ code: 'STOCK_RESERVATION_INVALID_INPUT' })
    await expect(getStockReservation(db, { ...target, reservationId: 'bad' })).rejects.toMatchObject({ code: 'STOCK_RESERVATION_INVALID_INPUT' })
    const error = new StockReservationError('STOCK_RESERVATION_INVALID_STATE')
    expect(isStockReservationError(error)).toBe(true)
    expect(isStockReservationError({ name: error.name, code: error.code, message: error.message, httpStatus: error.httpStatus })).toBe(true)
    expect(isStockReservationError({ name: error.name, code: 'OTHER', message: '', httpStatus: 409 })).toBe(false)
  })
})
