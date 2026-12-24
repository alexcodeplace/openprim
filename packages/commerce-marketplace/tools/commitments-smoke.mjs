import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq, sql } from 'drizzle-orm'
import { boolean, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core'
import { withTransactionIdentity } from '@openprim/db'
import { inventorySchema, inventoryItem, stockReservation, pushSchema, setInventory, reserve,
  consume, release, getAvailability, sweepStaleReservations } from '@openprim/commerce-inventory'
import { commitStockReservation, reconcileStockReservation, getStockReservation } from '@openprim/commerce-marketplace/commitments'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'

const checkouts = pgTable('stock_proof_checkout', { id: text('id').primaryKey(), state: text('state').notNull(), everCommitted: boolean('ever_committed').notNull() })
const lines = pgTable('stock_proof_line', { reservationId: uuid('reservation_id').primaryKey(), holderRef: text('holder_ref').notNull(), variantId: uuid('sku_id').notNull(), qty: integer('qty').notNull() })
const outcomes = pgTable('stock_proof_payment', { holderRef: text('holder_ref').primaryKey(), proofRef: text('proof_ref').notNull(), state: text('state').notNull() })
const schema = { ...inventorySchema, checkouts, lines, outcomes }
const legacySku = crypto.randomUUID()
const legacyReservation = crypto.randomUUID()
const harness = await startNativeProofDatabase(schema, async db => {
  await pushSchema(db)
  await db.execute(sql`INSERT INTO inventory_item(sku_id,quantity_total,quantity_sold) VALUES (${legacySku}::uuid,5,1)`)
  await db.execute(sql`INSERT INTO stock_reservation(id,sku_id,qty,holder_ref,expires_at)
    VALUES (${legacyReservation}::uuid,${legacySku}::uuid,2,'legacy-original',clock_timestamp()+interval '1 hour')`)
  // Test a genuinely populated pre-commitment schema, not only a repeated fresh install.
  await db.execute(sql`ALTER TABLE stock_reservation DROP COLUMN committed_at`)
  await pushSchema(db)
  await db.execute(sql`CREATE TABLE stock_proof_checkout(id text PRIMARY KEY,state text NOT NULL,ever_committed boolean NOT NULL)`)
  await db.execute(sql`CREATE TABLE stock_proof_line(reservation_id uuid PRIMARY KEY,holder_ref text NOT NULL REFERENCES stock_proof_checkout(id),sku_id uuid NOT NULL,qty integer NOT NULL)`)
  await db.execute(sql`CREATE TABLE stock_proof_payment(holder_ref text PRIMARY KEY REFERENCES stock_proof_checkout(id),proof_ref text NOT NULL UNIQUE,state text NOT NULL)`)
})
const { db, pool } = harness
let observed = 0
const reader = {
  async readCommitment(tx, target) {
    const [source] = await tx.select().from(checkouts).where(eq(checkouts.id, target.holderRef)).for('update')
    if (!source) return null
    const [line] = await tx.select().from(lines).where(and(eq(lines.reservationId, target.reservationId), eq(lines.holderRef, target.holderRef))).for('update')
    if (!line) return null
    if (source.state === 'paid' || (source.state === 'cancelled' && source.everCommitted)) {
      const [receipt] = await tx.select().from(outcomes).where(eq(outcomes.holderRef, target.holderRef)).limit(1)
      assert.ok(receipt && receipt.state === source.state && receipt.proofRef)
    }
    return { ...line, state: source.state }
  },
}
async function held(name, total = 1, qty = 1) {
  const variantId = crypto.randomUUID()
  return db.transaction(async tx => {
    await setInventory(tx, { variantId, quantityTotal: total })
    const { reservationId } = await reserve(tx, { variantId, qty, holderRef: name, ttlMs: 300000, now: new Date() })
    await tx.insert(checkouts).values({ id: name, state: 'draft', everCommitted: false })
    await tx.insert(lines).values({ reservationId, holderRef: name, variantId, qty })
    return { reservationId, holderRef: name, variantId }
  })
}
async function commit(database, target) {
  return database.transaction(async tx => {
    const facts = await reader.readCommitment(tx, target)
    assert.ok(facts && ['draft','committed'].includes(facts.state))
    await tx.update(checkouts).set({ state: 'committed', everCommitted: true }).where(eq(checkouts.id, target.holderRef))
    return commitStockReservation(tx, reader, target)
  })
}
async function settle(database, target, state) {
  return database.transaction(async tx => {
    const facts = await reader.readCommitment(tx, target)
    assert.ok(facts)
    if (['paid','cancelled'].includes(facts.state) && facts.state !== state) throw new Error('SOURCE_FINAL_CONFLICT')
    await tx.insert(outcomes).values({ holderRef: target.holderRef, proofRef: `verified-${target.holderRef}-${state}`, state }).onConflictDoNothing()
    await tx.update(checkouts).set({ state }).where(eq(checkouts.id, target.holderRef))
    return reconcileStockReservation(tx, reader, target)
  })
}
async function waitBlocked(pid, blocker) {
  const deadline = performance.now() + 5000
  while (performance.now() < deadline) {
    const result = await pool.query(`WITH RECURSIVE waits(pid) AS (
      SELECT $1::integer UNION SELECT unnest(pg_blocking_pids(pid)) FROM waits
    ) SELECT count(*)::integer AS n FROM waits WHERE pid=$2`, [pid, blocker])
    if (result.rows[0].n > 0) return
    await delay(10)
  }
  throw new Error('Expected distinct PostgreSQL source/inventory/reservation lock wait')
}
async function contend(lock, params, operations) {
  const clients = [], results = []
  let blocker, open = false
  try {
    blocker = await pool.connect(); clients.push(blocker)
    await blocker.query('BEGIN'); open = true
    await blocker.query(lock, params)
    const blockerPid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    const pids = [blockerPid]
    for (const operation of operations) {
      const client = await pool.connect(); clients.push(client)
      const pid = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
      pids.push(pid)
      results.push(operation(withTransactionIdentity(drizzle(client, { schema })))
        .then(value => ({ ok: true, value }), error => ({ ok: false, error })))
      // Enqueue in a known order and prove each contender really blocks, not merely starts a Promise.
      await waitBlocked(pid, blockerPid)
    }
    assert.equal(new Set(pids).size, pids.length)
    await blocker.query('COMMIT'); open = false
    const resolved = await Promise.all(results)
    observed++
    return resolved
  } finally {
    if (open) await blocker.query('ROLLBACK')
    await Promise.allSettled(results)
    for (const client of clients) client.release()
  }
}
const parentLock = 'SELECT sku_id FROM inventory_item WHERE sku_id=$1 FOR UPDATE'
const rowLock = 'SELECT id FROM stock_reservation WHERE id=$1 FOR UPDATE'
const sourceLock = 'SELECT id FROM stock_proof_checkout WHERE id=$1 FOR UPDATE'
async function invariant(target) {
  const { rows: [row] } = await pool.query(`SELECT quantity_total,quantity_sold,
    (SELECT coalesce(sum(qty),0)::integer FROM stock_reservation r WHERE r.sku_id=i.sku_id AND consumed_at IS NULL AND released_at IS NULL) AS active
    FROM inventory_item i WHERE sku_id=$1`, [target.variantId])
  assert.ok(row.quantity_sold >= 0 && row.active >= 0)
  assert.ok(row.quantity_total === null || row.quantity_sold + row.active <= row.quantity_total)
  return row
}
try {
  {
    const legacy = await getStockReservation(db, { reservationId: legacyReservation, holderRef: 'legacy-original' })
    assert.equal(legacy.qty, 2); assert.equal(legacy.committedAt, null)
    await pushSchema(db)
    assert.deepEqual(await getStockReservation(db, legacy), legacy)
    assert.equal(await db.transaction(tx => consume(tx, legacyReservation)), true)
    assert.equal(await db.transaction(tx => consume(tx, legacyReservation)), false)
    assert.equal((await invariant({ variantId: legacySku })).quantity_sold, 3)
  }
  {
    const target = await held('duplicate')
    const result = await contend(sourceLock, [target.holderRef], [q => commit(q, target), q => commit(q, target)])
    assert.ok(result.every(row => row.ok), result.find(row => !row.ok)?.error)
    assert.deepEqual(result[0].value, result[1].value)
    assert.equal((await invariant(target)).active, 1)
  }
  {
    const target = await held('commit-first')
    const future = new Date(Date.now() + 600000)
    const result = await contend(rowLock, [target.reservationId], [q => commit(q, target), q => sweepStaleReservations(q, future)])
    assert.equal(result[0].ok, true, result[0].error)
    assert.equal(result[1].ok, true, result[1].error)
    assert.equal((await getStockReservation(db, target)).releasedAt, null)
    assert.equal((await invariant(target)).active, 1)
    await db.transaction(async tx => {
      await reader.readCommitment(tx, target)
      await tx.update(checkouts).set({ state: 'unknown' }).where(eq(checkouts.id, target.holderRef))
    })
    await sweepStaleReservations(db, future)
    assert.equal((await db.transaction(tx => reconcileStockReservation(tx, reader, target))).releasedAt, null)
    assert.equal(await getAvailability(db, target.variantId), 0)
  }
  {
    const target = await held('sweep-first')
    const result = await contend(rowLock, [target.reservationId], [q => sweepStaleReservations(q, new Date(Date.now() + 600000)), q => commit(q, target)])
    assert.equal(result[0].ok, true, result[0].error)
    assert.equal(result[1].ok, false)
    assert.equal(result[1].error.code, 'STOCK_RESERVATION_INVALID_STATE')
    const row = await getStockReservation(db, target)
    assert.ok(row.releasedAt instanceof Date); assert.equal(row.committedAt, null)
    assert.equal((await db.select().from(checkouts).where(eq(checkouts.id, target.holderRef)))[0].state, 'draft')
    assert.equal((await invariant(target)).active, 0)
  }
  {
    const target = await held('paid-capacity')
    await commit(db, target)
    const result = await contend(parentLock, [target.variantId], [q => settle(q, target, 'paid'),
      q => q.transaction(tx => reserve(tx, { variantId: target.variantId, qty: 1, holderRef: 'competing-buyer', now: new Date() }))])
    assert.equal(result[0].ok, true, result[0].error)
    assert.equal(result[1].ok, false); assert.equal(result[1].error.code, 'OVERSOLD')
    assert.equal((await invariant(target)).quantity_sold, 1)
    assert.deepEqual(await settle(db, target, 'paid'), result[0].value)
  }
  {
    const target = await held('paid-correction', 2, 2)
    await commit(db, target)
    const result = await contend(parentLock, [target.variantId], [q => settle(q, target, 'paid'),
      q => q.transaction(tx => setInventory(tx, { variantId: target.variantId, quantityTotal: 1 }))])
    assert.equal(result[0].ok, true, result[0].error)
    assert.equal(result[1].ok, false); assert.equal(result[1].error.code, 'INVENTORY_VALIDATION')
    const row = await invariant(target)
    assert.equal(row.quantity_sold, 2); assert.equal(row.quantity_total, 2)
  }
  for (const first of ['paid','cancelled']) {
    const target = await held(`final-${first}`)
    await commit(db, target)
    const second = first === 'paid' ? 'cancelled' : 'paid'
    const result = await contend(sourceLock, [target.holderRef], [q => settle(q, target, first), q => settle(q, target, second)])
    assert.equal(result[0].ok, true, result[0].error)
    assert.equal(result[1].ok, false); assert.equal(result[1].error.message, 'SOURCE_FINAL_CONFLICT')
    const row = await invariant(target)
    assert.equal(row.active, 0); assert.equal(row.quantity_sold, first === 'paid' ? 1 : 0)
  }
  {
    const target = await held('legacy-bypass')
    await commit(db, target)
    const result = await contend(parentLock, [target.variantId], [q => q.transaction(tx => consume(tx, target.reservationId)),
      q => q.transaction(tx => release(tx, target.reservationId))])
    assert.ok(result.every(row => !row.ok && row.error.code === 'STOCK_RESERVATION_COMMITMENT_REQUIRED'))
    assert.equal((await invariant(target)).active, 1)
    assert.equal((await invariant(target)).quantity_sold, 0)
  }
  {
    const target = await held('faulted-sold-write')
    await commit(db, target)
    await db.execute(sql`CREATE FUNCTION reject_sold_effect() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$`)
    await db.execute(sql`CREATE TRIGGER reject_sold_effect BEFORE UPDATE ON inventory_item FOR EACH ROW EXECUTE FUNCTION reject_sold_effect()`)
    try {
      await assert.rejects(settle(db, target, 'paid'), error => error.code === 'STOCK_RESERVATION_INTEGRITY')
      assert.equal((await getStockReservation(db, target)).consumedAt, null)
      assert.equal((await invariant(target)).quantity_sold, 0)
      assert.equal((await db.select().from(outcomes).where(eq(outcomes.holderRef, target.holderRef))).length, 0)
    } finally {
      await db.execute(sql`DROP TRIGGER reject_sold_effect ON inventory_item`)
      await db.execute(sql`DROP FUNCTION reject_sold_effect()`)
    }
    assert.ok((await settle(db, target, 'paid')).consumedAt instanceof Date)
    assert.equal((await invariant(target)).quantity_sold, 1)
  }
  await pushSchema(db)
  assert.equal(observed, 8)
  console.log('SMOKE PASS: inventory/commitments public entrypoints, eight observed PostgreSQL commitment/sweep/source/capacity interleavings, unknown retention, legacy protection and exact stock effects')
} finally { await harness.stop() }
