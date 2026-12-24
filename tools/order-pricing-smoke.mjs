import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { drizzle } from 'drizzle-orm/node-postgres'
import { eq, sql } from 'drizzle-orm'
import { withTransactionIdentity } from '@openprim/db'
import { priceTaxedLines } from '@openprim/tax/line-pricing'
import { createOrder, assertOrderIntegrity, getOrderById, listOrders, pushSchema,
  order, orderLine, ordersSchema, vendorSplit } from '@openprim/commerce-orders'
import { system } from '@openprim/util/actor'
import { startNativeProofDatabase } from './native-financial-proof-db.mjs'

const buyer = crypto.randomUUID(), sellerA = crypto.randomUUID(), sellerB = crypto.randomUUID()
const skuA = crypto.randomUUID(), skuB = crypto.randomUUID()
const legacyOrderId = crypto.randomUUID()
const legacy = { idempotencyKey: 'pre-shipping-order', buyerRef: { userId: buyer }, currency: 'USD', priceMode: 'exclusive',
  subtotal: 1000n, tax: 100n, discount: 0n, total: 1100n,
  lines: [{ variantId: skuA, kind: 'physical', qty: 2, unitPrice: 500n, lineTotal: 1000n, currency: 'USD', vendorId: null }],
  splits: [{ vendorId: null, amount: 1100n, funder: 'platform' }] }
// Independent exact pre-column JSON fixture: valid historical request identity, not the new hasher.
const legacyHash = JSON.stringify({ buyerRef: { userId: buyer }, currency: 'USD', priceMode: 'exclusive',
  subtotal: '1000', tax: '100', discount: '0', total: '1100',
  lines: [{ variantId: skuA, kind: 'physical', qty: 2, unitPrice: '500', lineTotal: '1000', currency: 'USD', vendorId: null }],
  splits: [{ vendorId: null, amount: '1100', funder: 'platform' }] })
const harness = await startNativeProofDatabase(ordersSchema, async db => {
  await pushSchema(db)
  await db.execute(sql`ALTER TABLE "order" DROP COLUMN shipping`)
  await db.execute(sql`INSERT INTO "order"(id,buyer_user_id,status,currency,price_mode,subtotal,tax,discount,total,idempotency_key,request_hash)
    VALUES (${legacyOrderId}::uuid,${buyer}::uuid,'pending','USD','exclusive',1000,100,0,1100,${legacy.idempotencyKey},${legacyHash})`)
  await db.execute(sql`INSERT INTO order_line(order_id,variant_id,kind,qty,unit_price,line_total,vendor_id)
    VALUES (${legacyOrderId}::uuid,${skuA}::uuid,'physical',2,500,1000,NULL)`)
  await db.execute(sql`INSERT INTO vendor_split(order_id,vendor_id,amount,funder)
    VALUES (${legacyOrderId}::uuid,NULL,1100,'platform')`)
  await pushSchema(db)
})
const { db, pool } = harness
function pricedInput(mode, key) {
  const priced = priceTaxedLines({ currency: 'USD', lines: [
    { id: skuA, currency: 'USD', unitAmountMinor: 119n, quantity: 3, priceMode: mode, discountMinor: 1n,
      rate: { basisPoints: 1900, jurisdiction: 'fixture-region-a', ruleRef: 'merch-rule-v1' } },
    { id: skuB, currency: 'USD', unitAmountMinor: 105n, quantity: 2, priceMode: mode, discountMinor: 3n,
      rate: { basisPoints: 500, jurisdiction: 'fixture-region-b', ruleRef: 'reduced-rule-v1' } },
    { id: 'shipping-a', currency: 'USD', unitAmountMinor: 25n, quantity: 1, priceMode: mode, discountMinor: 0n,
      rate: { basisPoints: 1900, jurisdiction: 'fixture-region-a', ruleRef: 'shipping-rule-v1' } },
  ] })
  const [first, second, shipping] = priced.lines
  return { idempotencyKey: key, buyerRef: { userId: buyer }, currency: 'USD', priceMode: mode,
    subtotal: first.originalNetMinor + second.originalNetMinor, shipping: shipping.originalNetMinor,
    tax: priced.taxMinor, discount: priced.discountNetMinor, total: priced.totalMinor,
    lines: [first, second].map((item, index) => ({ variantId: item.id, kind: 'physical', qty: item.quantity,
      unitPrice: item.unitNetMinor, lineTotal: item.originalNetMinor, currency: item.currency, vendorId: index === 0 ? sellerA : sellerB })),
    // These are the complete buyer-charge allocation, not a claim about withdrawable seller proceeds.
    splits: [{ vendorId: sellerA, amount: first.totalMinor, funder: 'vendor' },
      { vendorId: sellerB, amount: second.totalMinor, funder: 'vendor' },
      { vendorId: null, amount: shipping.totalMinor, funder: 'platform' }] }
}
async function duplicateCreateProof(input) {
  const clients = []
  let release, announced
  const ready = new Promise(resolve => { announced = resolve })
  const releaseGate = new Promise(resolve => { release = resolve })
  let held, contenders = []
  try {
    const blocker = await pool.connect(); clients.push(blocker)
    const blockerPid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    const blockedDb = withTransactionIdentity(drizzle(blocker, { schema: ordersSchema }))
    held = blockedDb.transaction(async tx => {
      const result = await createOrder(tx, input)
      announced({ result })
      await releaseGate
      return result
    }).catch(error => { announced({ error }); throw error })
    const first = await ready
    if (first.error) throw first.error
    const pids = []
    for (let n = 0; n < 2; n++) {
      const client = await pool.connect(); clients.push(client)
      pids.push((await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid)
      const consumer = withTransactionIdentity(drizzle(client, { schema: ordersSchema }))
      contenders.push(consumer.transaction(tx => createOrder(tx, input)).then(value => ({ value }), error => ({ error })))
    }
    assert.equal(new Set([blockerPid, ...pids]).size, 3)
    const deadline = performance.now() + 5000
    let observed = false
    while (performance.now() < deadline) {
      const waiting = await pool.query(`WITH RECURSIVE waits(root,pid) AS (
        SELECT unnest($1::int[]),unnest($1::int[]) UNION SELECT root,unnest(pg_blocking_pids(pid)) FROM waits
      ) SELECT count(DISTINCT root)::integer AS n FROM waits WHERE pid=$2`, [pids, blockerPid])
      if (waiting.rows[0].n === 2) { observed = true; break }
      await delay(10)
    }
    assert.equal(observed, true, 'Both actual creation contenders must wait on the original uncommitted order identity')
    release()
    const original = await held
    const results = await Promise.all(contenders)
    for (const outcome of results) { assert.equal(outcome.error, undefined); assert.deepEqual(outcome.value, original) }
    const rows = await db.select().from(order).where(eq(order.idempotencyKey, input.idempotencyKey))
    assert.equal(rows.length, 1)
    assert.equal((await db.select().from(orderLine).where(eq(orderLine.orderId, original.id))).length, 2)
    assert.equal((await db.select().from(vendorSplit).where(eq(vendorSplit.orderId, original.id))).length, 3)
  } finally {
    release?.()
    await Promise.allSettled([...(held ? [held] : []), ...contenders])
    for (const client of clients) client.release()
  }
}
try {
  const old = await db.transaction(tx => createOrder(tx, legacy))
  assert.equal(old.id, legacyOrderId); assert.equal(old.shipping, 0n)
  assert.equal((await pool.query('SELECT request_hash FROM "order" WHERE id=$1', [old.id])).rows[0].request_hash, legacyHash)
  await pushSchema(db)
  assert.deepEqual(await db.transaction(tx => createOrder(tx, { ...legacy, shipping: 0n })), old)
  for (const mode of ['inclusive','exclusive']) {
    const input = pricedInput(mode, `priced-${mode}`)
    assertOrderIntegrity(input)
    const created = await db.transaction(tx => createOrder(tx, input))
    assert.equal(created.shipping, input.shipping)
    assert.equal(created.subtotal + created.shipping + created.tax - created.discount, created.total)
    assert.deepEqual(created.lines.map(item => item.variantId).sort(), [skuA, skuB].sort())
    assert.equal(created.lines.length, 2)
    assert.equal(created.splits.reduce((sum, item) => sum + item.amount, 0n), created.total)
    assert.deepEqual(await getOrderById(db, system, created.id), created)
    assert.deepEqual(await getOrderById(db, { userId: buyer, capabilities: [] }, created.id), { ...created, splits: [] })
    assert.equal(await getOrderById(db, { userId: crypto.randomUUID(), capabilities: [] }, created.id), null)
    assert.ok((await listOrders(db, { userId: buyer, capabilities: [] }, {})).items.some(item => item.id === created.id && item.shipping === input.shipping))
    await assert.rejects(db.transaction(tx => createOrder(tx, { ...input, shipping: input.shipping + 1n, discount: input.discount + 1n })), error => error.code === 'ORDER_IDEMPOTENCY_CONFLICT')
    const record = (await pool.query('SELECT subtotal,shipping,tax,discount,total,request_hash FROM "order" WHERE id=$1', [created.id])).rows[0]
    assert.equal(BigInt(record.shipping), input.shipping)
    assert.equal(JSON.parse(record.request_hash).shipping, input.shipping.toString())
  }
  const huge = 9007199254740993n
  const priced = priceTaxedLines({ currency: 'USD', lines: [{ id: skuA, currency: 'USD', unitAmountMinor: huge,
    quantity: 1, priceMode: 'exclusive', discountMinor: 0n, rate: { basisPoints: 0, jurisdiction: 'fixture', ruleRef: 'zero' } }] })
  const high = await db.transaction(tx => createOrder(tx, { idempotencyKey: 'exact-high-value', buyerRef: { userId: buyer }, currency: 'USD', priceMode: 'exclusive',
    subtotal: priced.originalNetMinor, shipping: 1n, tax: priced.taxMinor, discount: priced.discountNetMinor, total: priced.totalMinor + 1n,
    lines: [{ variantId: skuA, kind: 'physical', qty: 1, unitPrice: priced.lines[0].unitNetMinor, lineTotal: priced.originalNetMinor, currency: 'USD' }],
    splits: [{ vendorId: null, amount: priced.totalMinor + 1n, funder: 'platform' }] }))
  assert.equal(high.total, huge + 1n)
  await duplicateCreateProof(pricedInput('inclusive', 'concurrent-price-identity'))
  console.log('SMOKE PASS: configured tax/order shipping public entrypoints, original VAT rounding, real product identities, legacy hash upgrade, exact bigint and observed concurrent creation replay')
} finally { await harness.stop() }
