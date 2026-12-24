import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { drizzle } from 'drizzle-orm/node-postgres'
import { sql } from 'drizzle-orm'
import { withTransactionIdentity } from '@openprim/db'
import { getAccountBalance, reserveAccountFunds, consumeAccountReservation } from '@openprim/ledger/accounts'
import { getOrderFinance, requestOrderRefund, claimOrderRefundDispatch } from '@openprim/commerce-orders/finance'
import { recordPurchaseRefundOutcome } from '@openprim/commerce-marketplace/purchase'
import { marketplaceSettlementSchema, reconcileMarketplaceEarnings, recordVerifiedVendorDestination, getVendorDestinations,
  requestVendorPayout, cancelVendorPayout, sendVendorPayout, reconcileVendorPayout, getVendorPayout,
  reviewVendor, configureVendorTerms, pushMarketplaceSettlementSchema } from '@openprim/commerce-marketplace/settlement'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'
import { setup, listing, prepare, pay, confirm, refund, terms, admin } from './settlement-fixture.mjs'

const schema = marketplaceSettlementSchema
const harness = await startNativeProofDatabase(schema, setup)
const { db, pool } = harness
let observed = 0
const owned = earning => ({ accountId: earning.accountId, ownerRef: earning.ownerUserId })
const reconcile = (database, context) => database.transaction(tx => reconcileMarketplaceEarnings(tx, context.config, context.purchase.id))
async function waitBlocked(pids, blocker) {
  const until = performance.now() + 5000
  while (performance.now() < until) {
    const result = await pool.query(`WITH RECURSIVE waits(root,pid) AS (
      SELECT unnest($1::int[]),unnest($1::int[]) UNION SELECT root,unnest(pg_blocking_pids(pid)) FROM waits
    ) SELECT count(DISTINCT root)::int AS count FROM waits WHERE pid=$2`, [pids, blocker])
    if (result.rows[0].count === pids.length) return
    await delay(10)
  }
  throw new Error('Expected independently connected seller source/account waits')
}
async function contend(lock, params, operations, beforeRelease) {
  const clients = [], pending = []
  let blocker, open = false
  try {
    blocker = await pool.connect(); clients.push(blocker)
    await blocker.query('BEGIN'); open = true
    await blocker.query(lock, params)
    const blockerPid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    if (beforeRelease) await beforeRelease(blocker)
    const pids = []
    for (const operation of operations) {
      const client = await pool.connect(); clients.push(client)
      pids.push((await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid)
      pending.push(operation(withTransactionIdentity(drizzle(client, { schema }))).then(value => ({ ok: true, value }), error => ({ ok: false, error })))
    }
    assert.equal(new Set([blockerPid, ...pids]).size, operations.length + 1)
    await waitBlocked(pids, blockerPid)
    await blocker.query('COMMIT'); open = false
    const results = await Promise.all(pending); observed++
    return results
  } finally {
    if (open) await blocker.query('ROLLBACK')
    await Promise.allSettled(pending)
    for (const client of clients) client.release()
  }
}
async function evidenceBeforeSend(sourceOperation, approve) {
  const clients = []
  let announce, release
  const ready = new Promise(resolve => { announce = resolve })
  const released = new Promise(resolve => { release = resolve })
  let source, send
  try {
    const a = await pool.connect(), b = await pool.connect(); clients.push(a, b)
    const pidA = (await a.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    const pidB = (await b.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    assert.notEqual(pidA, pidB)
    const sourceDb = withTransactionIdentity(drizzle(a, { schema })), sendDb = withTransactionIdentity(drizzle(b, { schema }))
    source = sourceDb.transaction(async tx => { const result = await sourceOperation(tx); announce(); await released; return result })
    await Promise.race([ready, source.then(() => { throw new Error('Source finished before the test release') })])
    send = approve(sendDb).then(value => ({ ok: true, value }), error => ({ ok: false, error }))
    await waitBlocked([pidB], pidA)
    release(); await source
    observed++
    return await send
  } finally {
    release()
    await Promise.allSettled([...(source ? [source] : []), ...(send ? [send] : [])])
    for (const client of clients) client.release()
  }
}
const sourceLock = 'SELECT id FROM settlement_fixture_customer WHERE id=$1 FOR UPDATE'
const vendorLock = 'SELECT id FROM vendor WHERE id=$1 FOR UPDATE'
const accountLock = 'SELECT id FROM ledger_account WHERE id=$1 FOR UPDATE'
async function verified(seller, operationId = 'destination-v1', recipient = 'native_destination') {
  return db.transaction(tx => recordVerifiedVendorDestination(tx, { vendorId: seller.vendorId, operationId,
    provider: 'native-payout', currency: 'EUR', recipient: { kind: 'account', id: recipient }, verifiedOwnerUserId: seller.actor.userId,
    verificationRef: `provider-${operationId}`, verifiedAt: new Date('2026-01-01T00:00:00Z') }))
}
function rail(outcome = { status: 'paid', providerRef: 'native_paid' }) {
  let submissions = 0, reads = 0
  const requests = []
  return { value: { provider: 'native-payout', async submitPayout(request) {
    submissions++; requests.push(structuredClone(request))
    const row = (await pool.query('SELECT state FROM affiliate_payout_transfers WHERE payout_id=$1', [request.payoutId])).rows[0]
    assert.equal(row.state, 'submitting', 'Native payout claim must commit before provider I/O')
    return outcome
  }, async readPayout(request, ref) {
    reads++
    assert.equal(request.recipient.id, requests[0].recipient.id)
    return { status: 'paid', providerRef: ref }
  } }, counts: () => ({ submissions, reads }), requests }
}
try {
  const seller = await listing(db), other = await listing(db)
  const purchase = await pay(db, await prepare(db, [seller, other]))
  let earning
  {
    const results = await contend(sourceLock, [purchase.buyer.userId], [q => reconcile(q, purchase), q => reconcile(q, purchase)])
    assert.ok(results.every(item => item.ok), results.find(item => !item.ok)?.error)
    assert.deepEqual(results[0].value, results[1].value)
    assert.equal(results[0].value.items.length, 2)
    earning = results[0].value.items.find(item => item.vendorId === seller.vendorId)
    assert.equal(earning.originalMinor, 900n)
    assert.equal((await getAccountBalance(db, owned(earning))).withdrawableMinor, 0n)
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM ledger_account_credit')).rows[0].n, 2)
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM affiliate_enrollments')).rows[0].n, 0)
  }
  {
    await confirm(db, purchase, [seller.vendorId])
    const results = await contend(sourceLock, [purchase.buyer.userId], [q => reconcile(q, purchase), q => reconcile(q, purchase)])
    assert.ok(results.every(item => item.ok), results.find(item => !item.ok)?.error)
    assert.deepEqual(results[0].value, results[1].value)
    earning = results[0].value.items.find(item => item.vendorId === seller.vendorId)
    assert.ok(earning.withdrawableAt instanceof Date)
    assert.equal(results[0].value.items.find(item => item.vendorId === other.vendorId).withdrawableAt, null)
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM ledger_account_authorization WHERE credit_id=$1', [earning.creditId])).rows[0].n, 1)
  }
  let destination
  {
    const input = { vendorId: seller.vendorId, operationId: 'destination-v1', provider: 'native-payout', currency: 'EUR',
      recipient: { kind: 'account', id: 'native_destination' }, verifiedOwnerUserId: seller.actor.userId,
      verificationRef: 'provider-destination-v1', verifiedAt: new Date('2026-01-01T00:00:00Z') }
    const results = await contend(vendorLock, [seller.vendorId], [
      q => q.transaction(tx => recordVerifiedVendorDestination(tx, input)), q => q.transaction(tx => recordVerifiedVendorDestination(tx, input)),
    ])
    assert.ok(results.every(item => item.ok), results.find(item => !item.ok)?.error)
    assert.deepEqual(results[0].value, results[1].value); destination = results[0].value
  }
  let payout
  {
    const request = { operationId: 'request-one', currency: 'EUR', amountMinor: 100n }
    const results = await contend(vendorLock, [seller.vendorId], [
      q => q.transaction(tx => requestVendorPayout(tx, seller.actor, request)),
      q => q.transaction(tx => requestVendorPayout(tx, seller.actor, request)),
    ])
    assert.ok(results.every(item => item.ok), results.find(item => !item.ok)?.error)
    assert.deepEqual(results[0].value, results[1].value); payout = results[0].value
    assert.equal(payout.destinationId, destination.id)
    assert.equal((await getAccountBalance(db, owned(earning))).maturedMinor, 800n)
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM affiliate_payouts')).rows[0].n, 1)
  }
  {
    const finance = await getOrderFinance(db, admin, purchase.purchase.orderId)
    const sourceItem = finance.items.find(item => item.vendorId === seller.vendorId && item.orderLineId !== null)
    const claim = await db.transaction(tx => requestOrderRefund(tx, admin, { orderId: purchase.purchase.orderId,
      operationId: 'refund-before-provider', items: [{ itemId: sourceItem.id, amountMinor: 119n }] }))
    await db.transaction(tx => claimOrderRefundDispatch(tx, claim.id))
    const provider = rail()
    const result = await evidenceBeforeSend(async tx => {
      const result = await recordPurchaseRefundOutcome(tx, purchase.config, purchase.purchase.id, claim.id,
        { kind: 'refunded', provider: 'fixture-rail', providerRef: 'native_partial_refund', amountMinor: claim.externalMinor, currency: 'EUR' })
      await tx.execute(sql`SELECT id FROM ledger_account WHERE id=${earning.accountId}::uuid FOR UPDATE`)
      return result
    }, q => sendVendorPayout(q, provider.value, admin, payout.payoutId))
    assert.equal(result.ok, false)
    assert.equal(result.error.code, 'PAYOUT_FUNDS_CHANGED')
    assert.equal(provider.counts().submissions, 0)
    assert.equal((await getVendorPayout(db, seller.actor, payout.payoutId)).state, 'ready')
    assert.equal((await getAccountBalance(db, owned(earning))).withdrawableMinor, 800n)
    await reconcile(db, purchase)
    const replacement = await verified(seller, 'destination-v2', 'future_destination')
    assert.equal((await getVendorDestinations(db, seller.actor))[0].id, replacement.id)
    assert.equal((await getVendorPayout(db, seller.actor, payout.payoutId)).destinationId, destination.id)
  }
  {
    const provider = rail({ status: 'unknown', code: 'UNCERTAIN_SUBMISSION' })
    const results = await contend(accountLock, [earning.accountId], [
      q => sendVendorPayout(q, provider.value, admin, payout.payoutId), q => sendVendorPayout(q, provider.value, admin, payout.payoutId),
    ])
    assert.ok(results.every(item => item.ok), results.find(item => !item.ok)?.error)
    assert.equal(provider.counts().submissions, 1)
    assert.equal(provider.requests[0].recipient.id, 'native_destination')
    assert.equal((await getVendorPayout(db, seller.actor, payout.payoutId)).state, 'unknown')
    assert.equal((await reconcileVendorPayout(db, provider.value, admin, payout.payoutId)).state, 'unknown')
    assert.equal(provider.counts().reads, 0)
    assert.equal((await reconcileVendorPayout(db, provider.value, admin, payout.payoutId, 'actual_original_transfer')).state, 'paid')
    assert.equal(provider.counts().reads, 1)
    assert.equal(provider.counts().submissions, 1)
  }
  {
    const request = await db.transaction(tx => requestVendorPayout(tx, seller.actor, { operationId: 'cancel-race', currency: 'EUR', amountMinor: 100n }))
    const results = await contend(vendorLock, [seller.vendorId], [
      q => q.transaction(tx => cancelVendorPayout(tx, seller.actor, request.payoutId)),
      q => q.transaction(tx => cancelVendorPayout(tx, seller.actor, request.payoutId)),
    ])
    assert.ok(results.every(item => item.ok), results.find(item => !item.ok)?.error)
    assert.deepEqual(results[0].value, results[1].value)
    assert.equal(results[0].value.state, 'cancelled')
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM ledger_account_restoration r JOIN affiliate_payouts p ON p.ledger_entry_id=r.reservation_id WHERE p.id=$1', [request.payoutId])).rows[0].n, 1)
  }
  {
    const lateSeller = await listing(db, { holdSeconds: 3600 })
    const late = await pay(db, await prepare(db, [lateSeller]))
    await db.transaction(tx => configureVendorTerms(tx, admin, terms(lateSeller.vendorId, 'new-terms', { holdSeconds: 0, withdrawalAnchor: 'paid' })))
    const results = await contend(vendorLock, [lateSeller.vendorId], [q => reconcile(q, late)], client =>
      client.query("UPDATE vendor SET status='suspended' WHERE id=$1", [lateSeller.vendorId]))
    assert.equal(results[0].ok, true, results[0].error)
    const source = results[0].value.items[0]
    assert.equal(source.settlementPolicyRef, lateSeller.version.id)
    assert.equal(source.matureAt.getTime(), source.paidAt.getTime() + 3600000)
    const balance = await getAccountBalance(db, owned(source))
    assert.equal(balance.account.status, 'frozen')
    assert.equal(balance.pendingMinor, 900n)
  }
  {
    const spentSeller = await listing(db, { withdrawalAnchor: 'paid' })
    const spent = await pay(db, await prepare(db, [spentSeller]))
    const source = (await reconcile(db, spent)).items[0]
    const reserved = await db.transaction(tx => reserveAccountFunds(tx, { ...owned(source), operationId: 'spent', amountMinor: 900n, currency: 'EUR', use: 'payout' }))
    await db.transaction(tx => consumeAccountReservation(tx, owned(source), reserved.id))
    await db.transaction(tx => reviewVendor(tx, admin, { vendorId: spentSeller.vendorId, operationId: 'suspended', action: 'suspend', reason: 'Actual source review' }))
    await refund(db, spent, spentSeller.vendorId)
    assert.equal((await reconcile(db, spent)).items[0].reversedMinor, 900n)
    const balance = await getAccountBalance(db, owned(source))
    assert.equal(balance.carriedDebtMinor, 900n)
    assert.equal(balance.lifetimeEarnedMinor, 900n)
    assert.equal(balance.account.status, 'frozen')
  }
  await pushMarketplaceSettlementSchema(db)
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM affiliate_enrollments')).rows[0].n, 0)
  assert.equal(observed, 8)
  console.log('SMOKE PASS: seller financial public exports, eight observed PostgreSQL source/account/payout interleavings, original terms and per-seller confirmation, committed-unapplied refund preflight, exact native credit/debt and read-only transfer recovery')
} finally { await harness.stop() }
