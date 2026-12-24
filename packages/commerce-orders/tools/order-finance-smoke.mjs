import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { drizzle } from 'drizzle-orm/node-postgres'
import { eq, sql } from 'drizzle-orm'
import { withTransactionIdentity } from '@openprim/db'
import { idempotencyKey } from '@openprim/billing'
import { pushAccountsSchema, openAccount, creditAccount, reserveAccountFunds, getAccountBalance } from '@openprim/ledger/accounts'
import { createOrder, claimForCharge, pushSchema, order } from '@openprim/commerce-orders'
import { executeRefund, reconcileStuckRefunds } from '@openprim/commerce-orders/returns'
import { priceTaxedLines } from '@openprim/tax/line-pricing'
import { bindOrderFinance, recordOrderPayment, getOrderFinance, requestOrderRefund,
  claimOrderRefundDispatch, recordOrderRefundOutcome, getOrderRefund, pushOrderFinanceSchema,
  orderFinanceSchema } from '@openprim/commerce-orders/finance'
import { system } from '@openprim/util/actor'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'

const harness = await startNativeProofDatabase(orderFinanceSchema, async db => {
  await pushSchema(db)
  await pushAccountsSchema(db)
  await pushOrderFinanceSchema(db)
  await db.execute(sql`CREATE TABLE finance_proof_receipt (
    ref text PRIMARY KEY, provider text NOT NULL, order_id uuid NOT NULL, kind text NOT NULL,
    amount_minor bigint NOT NULL, currency text NOT NULL, at timestamptz(3) NOT NULL
  )`)
})
const { db, pool } = harness
const admin = system
let interleavings = 0
async function fixture(key, creditMinor = 600n, reused = null) {
  const buyer = reused?.ownerRef ?? crypto.randomUUID()
  const variants = [crypto.randomUUID(), crypto.randomUUID()]
  const price = priceTaxedLines({ currency: 'USD', lines: [
    { id: 'a', currency: 'USD', unitAmountMinor: 1000n, quantity: 1, priceMode: 'exclusive', discountMinor: 100n,
      rate: { basisPoints: 1111, jurisdiction: 'configured-fixture', ruleRef: 'goods-a-v1' } },
    { id: 'b', currency: 'USD', unitAmountMinor: 500n, quantity: 1, priceMode: 'exclusive', discountMinor: 0n,
      rate: { basisPoints: 1000, jurisdiction: 'configured-fixture', ruleRef: 'goods-b-v1' } },
    { id: 'shipping', currency: 'USD', unitAmountMinor: 100n, quantity: 1, priceMode: 'exclusive', discountMinor: 0n,
      rate: { basisPoints: 1000, jurisdiction: 'configured-fixture', ruleRef: 'shipping-v1' } },
  ] })
  assert.equal(price.totalMinor, 1660n)
  const created = await db.transaction(tx => createOrder(tx, {
    idempotencyKey: key, buyerRef: { userId: buyer }, currency: 'USD', priceMode: 'exclusive',
    subtotal: price.lines[0].originalNetMinor + price.lines[1].originalNetMinor, shipping: price.lines[2].netMinor,
    tax: price.taxMinor, discount: price.discountNetMinor, total: price.totalMinor,
    lines: price.lines.slice(0, 2).map((line, index) => ({ variantId: variants[index], kind: 'physical', qty: 1,
      unitPrice: line.unitNetMinor, lineTotal: line.originalNetMinor, currency: 'USD', vendorId: `seller-${index}` })),
    splits: [{ vendorId: 'seller-0', amount: 900n, funder: 'vendor' }, { vendorId: 'seller-1', amount: 400n, funder: 'vendor' },
      { vendorId: null, amount: 360n, funder: 'platform' }],
  }))
  let credit = reused
  if (!credit && creditMinor > 0n) credit = await db.transaction(async tx => {
    const account = await openAccount(tx, { ownerRef: buyer, purpose: 'referral-credit', kind: 'credit', currency: 'USD' })
    await creditAccount(tx, { accountId: account.id, ownerRef: buyer, operationId: `seed-${key}`, amountMinor: 2000n, currency: 'USD',
      sourceType: 'native-fixture', sourceId: key, matureAt: new Date(0), withdrawableAt: null })
    const held = await reserveAccountFunds(tx, { accountId: account.id, ownerRef: buyer, operationId: `checkout-${key}`,
      amountMinor: creditMinor, currency: 'USD', use: 'purchase' })
    return { accountId: account.id, ownerRef: buyer, reservationId: held.id, amountMinor: creditMinor }
  })
  const shares = [800n, 400n, 100n], rewardBudgets = [100n, 50n, 0n]
  const input = { orderId: created.id, chargeKey: idempotencyKey(['charge', created.id]),
    provider: creditMinor === created.total ? null : 'native-provider', externalMinor: created.total - creditMinor, credit,
    items: price.lines.map((line, index) => ({ id: line.id,
      orderLineId: index === 2 ? null : created.lines.find(item => item.variantId === variants[index]).id,
      vendorId: index === 1 ? 'seller-1' : 'seller-0', originalNetMinor: line.originalNetMinor,
      discountNetMinor: line.discountNetMinor, taxMinor: line.taxMinor, platformTaxMinor: line.taxMinor,
      vendorShareMinor: shares[index], rewardBudgetMinor: rewardBudgets[index], rate: line.rate })),
  }
  const evidence = input.provider === null ? { kind: 'account', currency: 'USD' } : {
    kind: 'provider', provider: input.provider, providerRef: `provider-${key}`, currency: 'USD',
    amountMinor: input.externalMinor, settledAt: new Date(),
  }
  if (evidence.kind === 'provider') await pool.query('INSERT INTO finance_proof_receipt VALUES($1,$2,$3,$4,$5,$6,$7)',
    [evidence.providerRef, evidence.provider, created.id, 'payment', evidence.amountMinor.toString(), evidence.currency, evidence.settledAt])
  return { created, buyer, credit, input, evidence }
}
async function pay(database, context) {
  let evidence = context.evidence
  if (evidence.kind === 'provider') {
    const receipt = (await pool.query('SELECT * FROM finance_proof_receipt WHERE ref=$1 AND order_id=$2 AND kind=$3',
      [evidence.providerRef, context.created.id, 'payment'])).rows[0]
    assert.ok(receipt)
    evidence = { kind: 'provider', provider: receipt.provider, providerRef: receipt.ref,
      amountMinor: BigInt(receipt.amount_minor), currency: receipt.currency, settledAt: receipt.at }
  }
  return database.transaction(tx => recordOrderPayment(tx, context.created.id, evidence))
}
async function prepared(key, creditMinor = 600n) {
  const context = await fixture(key, creditMinor)
  await db.transaction(tx => bindOrderFinance(tx, context.input))
  await db.transaction(tx => claimForCharge(tx, context.created.id))
  return context
}
const requestRefund = (database, context, operationId, items) => database.transaction(tx => requestOrderRefund(tx, admin,
  { orderId: context.created.id, operationId, items }))
async function successEvidence(refund, context, ref) {
  if (refund.externalMinor === 0n) return { kind: 'account' }
  await pool.query('INSERT INTO finance_proof_receipt VALUES($1,$2,$3,$4,$5,$6,$7)',
    [ref, 'native-provider', context.created.id, 'refund', refund.externalMinor.toString(), refund.currency, new Date()])
  const receipt = (await pool.query('SELECT * FROM finance_proof_receipt WHERE ref=$1', [ref])).rows[0]
  return { kind: 'refunded', provider: receipt.provider, providerRef: receipt.ref,
    amountMinor: BigInt(receipt.amount_minor), currency: receipt.currency }
}
async function waitBlocked(pids, blocker) {
  const deadline = performance.now() + 5000
  while (performance.now() < deadline) {
    const result = await pool.query(`WITH RECURSIVE waits(root,pid) AS (
      SELECT unnest($1::int[]),unnest($1::int[]) UNION SELECT root,unnest(pg_blocking_pids(pid)) FROM waits
    ) SELECT count(DISTINCT root)::integer AS count FROM waits WHERE pid=$2`, [pids, blocker])
    if (result.rows[0].count === pids.length) return
    await delay(10)
  }
  throw new Error('Expected real order/account/finance lock waits on separate PostgreSQL connections')
}
async function contend(lock, params, operations) {
  const clients = [], outcomes = []
  let blocker, open = false
  try {
    blocker = await pool.connect(); clients.push(blocker)
    await blocker.query('BEGIN'); open = true
    await blocker.query(lock, params)
    const blockerPid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    const pids = []
    for (const operation of operations) {
      const client = await pool.connect(); clients.push(client)
      pids.push((await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid)
      outcomes.push(operation(withTransactionIdentity(drizzle(client, { schema: orderFinanceSchema })))
        .then(value => ({ ok: true, value }), error => ({ ok: false, error })))
    }
    assert.equal(new Set([blockerPid, ...pids]).size, operations.length + 1)
    await waitBlocked(pids, blockerPid)
    await blocker.query('COMMIT'); open = false
    const result = await Promise.all(outcomes)
    interleavings++
    return result
  } finally {
    if (open) await blocker.query('ROLLBACK')
    await Promise.allSettled(outcomes)
    for (const client of clients) client.release()
  }
}
const orderLock = 'SELECT id FROM "order" WHERE id=$1 FOR UPDATE'
try {
  const context = await fixture('duplicate-bind')
  {
    const result = await contend(orderLock, [context.created.id], [
      q => q.transaction(tx => bindOrderFinance(tx, context.input)), q => q.transaction(tx => bindOrderFinance(tx, context.input)),
    ])
    assert.ok(result.every(item => item.ok), result.find(item => !item.ok)?.error)
    assert.deepEqual(result[0].value, result[1].value)
    assert.deepEqual(result[0].value.items.map(item => item.creditMinor), [361n, 199n, 40n])
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM order_finance WHERE order_id=$1', [context.created.id])).rows[0].n, 1)
  }
  {
    const one = await fixture('one-held-account'), two = await fixture('reuse-held-account', 600n, one.credit)
    const result = await contend('SELECT id FROM ledger_account WHERE id=$1 FOR UPDATE', [one.credit.accountId], [
      q => q.transaction(tx => bindOrderFinance(tx, one.input)), q => q.transaction(tx => bindOrderFinance(tx, two.input)),
    ])
    assert.equal(result.filter(item => item.ok).length, 1)
    assert.equal(result.find(item => !item.ok).error.code, 'ORDER_FINANCE_CONFLICT')
  }
  await db.transaction(tx => claimForCharge(tx, context.created.id))
  {
    const result = await contend(orderLock, [context.created.id], [q => pay(q, context), q => pay(q, context)])
    assert.ok(result.every(item => item.ok), result.find(item => !item.ok)?.error)
    assert.deepEqual(result[0].value, result[1].value)
    assert.equal((await getAccountBalance(db, context.credit)).maturedMinor, 1400n)
    const payment = (await pool.query('SELECT delta FROM ledger_entries WHERE idempotency_key=$1', [idempotencyKey(['charge', context.input.chargeKey])])).rows
    assert.deepEqual(payment.map(row => BigInt(row.delta)), [1060n])
  }
  let firstRefund
  {
    const result = await contend(orderLock, [context.created.id], [
      q => requestRefund(q, context, 'same-refund', [{ itemId: 'a', amountMinor: 100n }]),
      q => requestRefund(q, context, 'same-refund', [{ itemId: 'a', amountMinor: 100n }]),
    ])
    assert.ok(result.every(item => item.ok), result.find(item => !item.ok)?.error)
    assert.deepEqual(result[0].value, result[1].value)
    firstRefund = result[0].value
  }
  {
    const result = await contend(orderLock, [context.created.id], [
      q => q.transaction(tx => claimOrderRefundDispatch(tx, firstRefund.id)),
      q => q.transaction(tx => claimOrderRefundDispatch(tx, firstRefund.id)),
    ])
    assert.ok(result.every(item => item.ok), result.find(item => !item.ok)?.error)
    assert.equal(result.filter(item => item.value !== null).length, 1)
  }
  await db.transaction(tx => recordOrderRefundOutcome(tx, firstRefund.id, { kind: 'unknown' }))
  assert.equal((await getAccountBalance(db, context.credit)).maturedMinor, 1400n)
  await assert.rejects(requestRefund(db, context, 'another', [{ itemId: 'b', amountMinor: 1n }]), error => error.code === 'ORDER_FINANCE_BUSY')
  {
    const evidence = await successEvidence(firstRefund, context, 'refund-first')
    const result = await contend(orderLock, [context.created.id], [
      q => q.transaction(tx => recordOrderRefundOutcome(tx, firstRefund.id, evidence)),
      q => q.transaction(tx => recordOrderRefundOutcome(tx, firstRefund.id, evidence)),
    ])
    assert.ok(result.every(item => item.ok), result.find(item => !item.ok)?.error)
    assert.deepEqual(result[0].value, result[1].value)
    assert.equal(result[0].value.externalMinor, 63n)
    assert.equal(result[0].value.creditMinor, 37n)
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM ledger_account_restoration WHERE reservation_id=$1', [context.credit.reservationId])).rows[0].n, 1)
  }
  {
    const result = await contend(orderLock, [context.created.id], [
      q => requestRefund(q, context, 'competing-a', [{ itemId: 'a', amountMinor: 900n }]),
      q => requestRefund(q, context, 'competing-b', [{ itemId: 'a', amountMinor: 900n }]),
    ])
    assert.equal(result.filter(item => item.ok).length, 1)
    assert.equal(result.find(item => !item.ok).error.code, 'ORDER_FINANCE_BUSY')
    const winner = result.find(item => item.ok).value
    await db.transaction(tx => claimOrderRefundDispatch(tx, winner.id))
    const evidence = await successEvidence(winner, context, 'refund-a-rest')
    await db.transaction(tx => recordOrderRefundOutcome(tx, winner.id, evidence))
    await assert.rejects(requestRefund(db, context, 'over-a', [{ itemId: 'a', amountMinor: 1n }]), error => error.code === 'ORDER_FINANCE_REFUND_EXCEEDS_ITEM')
    const remaining = await requestRefund(db, context, 'complete', [{ itemId: 'b', amountMinor: 550n }, { itemId: 'shipping', amountMinor: 110n }])
    await db.transaction(tx => claimOrderRefundDispatch(tx, remaining.id))
    const remainingEvidence = await successEvidence(remaining, context, 'refund-complete')
    await db.transaction(tx => recordOrderRefundOutcome(tx, remaining.id, remainingEvidence))
    assert.equal((await getAccountBalance(db, context.credit)).maturedMinor, 2000n)
    assert.equal((await getAccountBalance(db, context.credit)).lifetimeEarnedMinor, 2000n)
    const finance = await getOrderFinance(db, admin, context.created.id)
    assert.equal(finance.items.reduce((sum, item) => sum + item.refundedExternalMinor, 0n), 1060n)
    assert.equal(finance.items.reduce((sum, item) => sum + item.refundedCreditMinor, 0n), 600n)
    assert.equal(finance.items.reduce((sum, item) => sum + item.refundedVendorMinor, 0n), 1300n)
    assert.equal((await db.select({ status: order.status }).from(order).where(eq(order.id, context.created.id)))[0].status, 'refunded')
  }
  {
    const scoped = await prepared('vendor-scope')
    await pay(db, scoped)
    await assert.rejects(db.transaction(tx => requestOrderRefund(tx, { userId: crypto.randomUUID(), capabilities: [], vendorId: 'seller-0' }, {
      orderId: scoped.created.id, operationId: 'foreign', items: [{ itemId: 'b', amountMinor: 1n }],
    })), error => error.code === 'ORDER_FINANCE_NOT_FOUND')
    assert.equal(await getOrderFinance(db, { userId: scoped.buyer, capabilities: [] }, scoped.created.id), null)
    const gift = await requestRefund(db, scoped, 'original-a', [{ itemId: 'a', amountMinor: 1000n }])
    assert.equal(await getOrderRefund(db, { userId: crypto.randomUUID(), capabilities: [], vendorId: 'seller-1' }, gift.id), null)
    let calls = 0
    const provider = async () => { calls++; return { kind: 'pending' } }
    await assert.rejects(executeRefund(db, admin, scoped.created.id, [{ orderLineId: scoped.created.lines[0].id, qty: 1, amount: 1n }], provider), error => error.field === 'finance')
    const sweep = await reconcileStuckRefunds(db, provider)
    assert.equal(sweep.scanned, 0); assert.equal(calls, 0)
  }
  {
    const onlyCredit = await prepared('account-only', 1660n)
    await pay(db, onlyCredit)
    const refund = await requestRefund(db, onlyCredit, 'return-all', [
      { itemId: 'a', amountMinor: 1000n }, { itemId: 'b', amountMinor: 550n }, { itemId: 'shipping', amountMinor: 110n },
    ])
    assert.equal(refund.externalMinor, 0n)
    await db.transaction(tx => claimOrderRefundDispatch(tx, refund.id))
    await db.transaction(tx => recordOrderRefundOutcome(tx, refund.id, { kind: 'account' }))
    assert.equal((await getAccountBalance(db, onlyCredit.credit)).maturedMinor, 2000n)
  }
  await pushOrderFinanceSchema(db)
  assert.equal(interleavings, 7)
  console.log('SMOKE PASS: orders/finance public entrypoints, seven observed PostgreSQL funding/payment/refund interleavings, exact configured tax and split-tender conservation, original credit restoration and legacy isolation')
} finally { await harness.stop() }
