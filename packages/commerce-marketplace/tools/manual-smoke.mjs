import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { drizzle } from 'drizzle-orm/node-postgres'
import { withTransactionIdentity } from '@openprim/db'
import { createOrder, claimForCharge, markPaid, recordStep, pushSchema as pushOrders } from '@openprim/commerce-orders'
import { pushSchema as pushFulfillment } from '@openprim/commerce-fulfillment'
import { createShipment } from '@openprim/commerce-fulfillment'
import { createManualShipment, advanceManualShipment, getManualShipment, issuePickupProof,
  manualFulfillmentDbSchema, pushManualSchema } from '@openprim/commerce-marketplace/manual'
import { quoteShipping, isShippingQuoteError } from '@openprim/commerce-fulfillment/shipping'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'

const schema = manualFulfillmentDbSchema
const admin = { userId: 'test-administrator', capabilities: ['orders.manage', 'vendors.manage', 'affiliate.manage'] }
const buyer = { userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', capabilities: [] }
const seller = { userId: 'seller-user', capabilities: [], vendorId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }
const address = { line1: '1 Test Street', city: 'Test City', country: 'US', postalCode: '00000' }
const harness = await startNativeProofDatabase(schema, async db => { await pushOrders(db); await pushFulfillment(db); await pushManualSchema(db) })
const { db, pool } = harness
async function seed() {
  return db.transaction(async tx => {
    const order = await createOrder(tx, { idempotencyKey: crypto.randomUUID(), buyerRef: { userId: buyer.userId },
      currency: 'USD', priceMode: 'exclusive', subtotal: 100n, tax: 0n, discount: 0n, total: 100n,
      lines: [{ variantId: crypto.randomUUID(), kind: 'physical', qty: 1, unitPrice: 100n, lineTotal: 100n, currency: 'USD', vendorId: seller.vendorId }],
      splits: [{ vendorId: seller.vendorId, amount: 100n, funder: 'vendor' }] })
    await claimForCharge(tx, order.id); await markPaid(tx, order.id, `charge_${order.id}`)
    return order
  })
}
const request = (order, method = 'delivery') => ({ orderId: order.id, operationId: 'create', lineIds: order.lines.map(line => line.id), method, address,
  ...(method === 'pickup' ? { pickupLocationId: 'fixture_counter' } : {}) })
const advance = (q, id, command, actor = seller, operationId = crypto.randomUUID()) =>
  q.transaction(tx => advanceManualShipment(tx, actor, { shipmentId: id, operationId, command }))
async function waitBlocked(pids, blocker) {
  const deadline = performance.now() + 5000
  while (performance.now() < deadline) {
    const rows = await pool.query(`WITH RECURSIVE waits(root,pid) AS (
      SELECT unnest($1::int[]), unnest($1::int[]) UNION
      SELECT root, unnest(pg_blocking_pids(pid)) FROM waits
    ) SELECT count(DISTINCT root)::int AS n FROM waits WHERE pid=$2`, [pids, blocker])
    if (rows.rows[0].n === pids.length) return
    await delay(10)
  }
  throw new Error('Expected actual independent PostgreSQL operations to wait on the held order row')
}
async function contend(orderId, operations) {
  const clients = [], pending = []
  let locked = false, blocker
  try {
    blocker = await pool.connect(); clients.push(blocker)
    await blocker.query('BEGIN'); locked = true
    await blocker.query('SELECT id FROM "order" WHERE id=$1 FOR UPDATE', [orderId])
    const blockerPid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    const pids = []
    for (const operation of operations) {
      const client = await pool.connect(); clients.push(client)
      pids.push((await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid)
      const connected = withTransactionIdentity(drizzle(client, { schema }))
      pending.push(operation(connected).then(value => ({ ok: true, value }), error => ({ ok: false, error })))
    }
    assert.equal(new Set([blockerPid, ...pids]).size, operations.length + 1)
    await waitBlocked(pids, blockerPid)
    await blocker.query('COMMIT'); locked = false
    return await Promise.all(pending)
  } finally {
    if (locked) await blocker.query('ROLLBACK')
    await Promise.allSettled(pending)
    for (const client of clients) client.release()
  }
}
async function mutationBefore(orderId, mutate, operation) {
  const clients = []
  let blocker, open = false, pending
  try {
    blocker = await pool.connect(); clients.push(blocker)
    const second = await pool.connect(); clients.push(second)
    await blocker.query('BEGIN'); open = true
    await blocker.query('SELECT id FROM "order" WHERE id=$1 FOR UPDATE', [orderId])
    await mutate(blocker)
    const firstPid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    const secondPid = (await second.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    pending = operation(withTransactionIdentity(drizzle(second, { schema }))).then(value => ({ ok: true, value }), error => ({ ok: false, error }))
    await waitBlocked([secondPid], firstPid)
    await blocker.query('COMMIT'); open = false
    return await pending
  } finally {
    if (open) await blocker.query('ROLLBACK')
    if (pending) await pending
    for (const client of clients) client.release()
  }
}

try {
  const service = { id: 'standard', method: 'delivery', vendorId: seller.vendorId, currency: 'USD', priceMode: 'exclusive',
    amountMinor: 499n, freeThresholdMinor: 5000n, countries: ['US'] }
  const group = { id: 'parcel', vendorId: seller.vendorId, qualifyingSubtotalMinor: 5000n, selectedServiceId: 'standard', destinationCountry: 'US', services: [service] }
  assert.equal(quoteShipping({ currency: 'USD', groups: [group] }).totalMinor, 0n)
  assert.throws(() => quoteShipping({ currency: 'USD', groups: [{ ...group, destinationCountry: 'CA' }] }), isShippingQuoteError)
  {
    const order = await seed(), input = request(order)
    const results = await contend(order.id, [q => q.transaction(tx => createManualShipment(tx, admin, input)), q => q.transaction(tx => createManualShipment(tx, admin, input))])
    assert.ok(results.every(r => r.ok))
    assert.equal(results[0].value.shipment.id, results[1].value.shipment.id)
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM shipment WHERE order_id=$1', [order.id])).rows[0].n, 1)
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM order_step WHERE order_id=$1', [order.id])).rows[0].n, 1)
  }
  {
    const order = await seed(), input = request(order)
    const results = await contend(order.id, [q => q.transaction(tx => createManualShipment(tx, admin, input)), q => q.transaction(tx => createManualShipment(tx, admin, { ...input, operationId: 'competing' }))])
    assert.equal(results.filter(r => r.ok).length, 1)
    assert.equal(results.find(r => !r.ok).error.code, 'SHIPMENT_CONFLICT')
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM shipment WHERE order_id=$1', [order.id])).rows[0].n, 1)
  }
  {
    const order = await seed()
    const parcel = await db.transaction(tx => createManualShipment(tx, admin, request(order, 'pickup')))
    await advance(db, parcel.shipment.id, { kind: 'pickup-ready' })
    const proof = await db.transaction(tx => issuePickupProof(tx, buyer, { shipmentId: parcel.shipment.id, ttlSeconds: 300 }))
    const results = await contend(order.id, [q => advance(q, parcel.shipment.id, { kind: 'pickup-collected', token: proof.token }, seller, 'handoff-a'), q => advance(q, parcel.shipment.id, { kind: 'pickup-collected', token: proof.token }, seller, 'handoff-b')])
    assert.equal(results.filter(r => r.ok).length, 1)
    assert.equal(results.find(r => !r.ok).error.code, 'SHIPMENT_INVALID_STATE')
    const state = await getManualShipment(db, buyer, parcel.shipment.id)
    assert.equal(state.shipment.status, 'picked_up'); assert.ok(state.confirmedAt)
    const winner = results[0].ok ? 'handoff-a' : 'handoff-b'
    const replay = await advance(db, parcel.shipment.id, { kind: 'pickup-collected', token: proof.token }, seller, winner)
    assert.equal(replay.confirmedAt.getTime(), state.confirmedAt.getTime())
    const row = (await pool.query('SELECT pickup_proof_hash, pickup_proof_expires_at FROM manual_shipment WHERE shipment_id=$1', [parcel.shipment.id])).rows[0]
    assert.equal(row.pickup_proof_hash, null); assert.equal(row.pickup_proof_expires_at, null)
    const events = await pool.query('SELECT command FROM manual_shipment_event WHERE shipment_id=$1', [parcel.shipment.id])
    assert.ok(!JSON.stringify(events.rows).includes(proof.token))
  }
  {
    const order = await seed(), parcel = await db.transaction(tx => createManualShipment(tx, admin, request(order)))
    await advance(db, parcel.shipment.id, { kind: 'dispatch' })
    const reported = await advance(db, parcel.shipment.id, { kind: 'delivery-reported' })
    assert.equal(reported.confirmedAt, null)
    const results = await contend(order.id, [q => advance(q, parcel.shipment.id, { kind: 'confirm-receipt' }, buyer, 'receipt-a'), q => advance(q, parcel.shipment.id, { kind: 'confirm-receipt' }, buyer, 'receipt-b')])
    assert.equal(results.filter(r => r.ok).length, 1)
    assert.equal(results.find(r => !r.ok).error.code, 'SHIPMENT_INVALID_STATE')
    assert.equal((await getManualShipment(db, buyer, parcel.shipment.id)).shipment.status, 'confirmed')
  }
  {
    const order = await seed(), parcel = await db.transaction(tx => createManualShipment(tx, admin, request(order, 'pickup')))
    const results = await contend(order.id, [q => advance(q, parcel.shipment.id, { kind: 'cancel' }), q => advance(q, parcel.shipment.id, { kind: 'pickup-ready' })])
    assert.ok(results[0].ok)
    const state = await getManualShipment(db, buyer, parcel.shipment.id)
    assert.equal(state.shipment.status, 'cancelled'); assert.equal(state.confirmedAt, null)
    if (!results[1].ok) assert.equal(results[1].error.code, 'SHIPMENT_INVALID_STATE')
  }
  {
    const order = await seed(), parcel = await db.transaction(tx => createManualShipment(tx, admin, request(order, 'pickup')))
    await advance(db, parcel.shipment.id, { kind: 'pickup-ready' })
    const proof = await db.transaction(tx => issuePickupProof(tx, buyer, { shipmentId: parcel.shipment.id, ttlSeconds: 300 }))
    const result = await mutationBefore(order.id, client => client.query('UPDATE "order" SET status=$1 WHERE id=$2', ['refunded', order.id]),
      q => advance(q, parcel.shipment.id, { kind: 'pickup-collected', token: proof.token }))
    assert.equal(result.ok, false); assert.equal(result.error.code, 'SHIPMENT_NOT_PAID')
    assert.equal((await getManualShipment(db, buyer, parcel.shipment.id)).shipment.status, 'pickup_ready')
  }
  {
    // The legacy and manual path share the exact original marker; no duplicate parcel after legacy allocation.
    const order = await seed(), input = request(order)
    const legacy = await db.transaction(async tx => {
      assert.equal(await recordStep(tx, order.id, `fulfill:${order.lines[0].id}`, { kind: 'physical' }), true)
      return createShipment(tx, { orderId: order.id, lineIds: input.lineIds, address })
    })
    await assert.rejects(db.transaction(tx => createManualShipment(tx, admin, input)), { code: 'SHIPMENT_CONFLICT' })
    assert.equal((await pool.query('SELECT id FROM shipment WHERE order_id=$1', [order.id])).rows[0].id, legacy.id)
  }
  console.log('SMOKE PASS: manual fulfillment public entrypoints, six observed PostgreSQL interleavings, one-use buyer pickup proof, immutable replay and legacy allocation compatibility')
} finally { await harness.stop() }
