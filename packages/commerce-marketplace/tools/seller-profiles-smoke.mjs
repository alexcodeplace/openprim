import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { drizzle } from 'drizzle-orm/node-postgres'
import { eq, sql } from 'drizzle-orm'
import { withTransactionIdentity } from '@openprim/db'
import { openAccount, creditAccount, getAccountBalance, reserveAccountFunds, pushAccountsSchema } from '@openprim/ledger/accounts'
import { pushSchema, vendor } from '@openprim/commerce-marketplace'
import { applySeller, getSellerProfile, getAdminSellerProfile, listSellerApplications, configureSellerShipping,
  configureSellerTerms, reviewSeller, createMarketplaceVendorReader, pushMarketplaceSettlementSchema,
  marketplaceSettlementSchema, sellerAccountLink } from '@openprim/commerce-marketplace/settlement'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'

const harness = await startNativeProofDatabase(marketplaceSettlementSchema, async db => {
  await pushSchema(db); await pushAccountsSchema(db); await pushMarketplaceSettlementSchema(db)
})
const { db, pool } = harness
const admin = { userId: crypto.randomUUID(), capabilities: ['orders.manage', 'vendors.manage', 'affiliate.manage'] }
const origin = { name: 'Configured Seller', line1: '10 Warehouse Street', city: 'Test City', postalCode: '', country: 'DE' }
function shipping(amount = 119n) {
  return { origin, services: [
    { id: 'delivery', method: 'delivery', currency: 'EUR', priceMode: 'inclusive', amountMinor: amount, freeThresholdMinor: null, countries: ['DE'] },
    { id: 'pickup', method: 'pickup', currency: 'EUR', priceMode: 'inclusive', amountMinor: 0n, freeThresholdMinor: null, countries: ['DE'], pickupLocationId: 'actual-pickup' },
  ] }
}
function terms(vendorId, operationId = 'terms-v1', bps = 2000) {
  return { vendorId, operationId, merchandiseFeeBasisPoints: bps, shippingFeeBasisPoints: 0,
    rules: [{ currency: 'EUR', holdSeconds: 0, withdrawalAnchor: 'confirmed', withdrawalDelaySeconds: 0, minimumPayoutMinor: 100n }] }
}
async function configured() {
  const actor = { userId: crypto.randomUUID(), capabilities: [] }
  const profile = await db.transaction(tx => applySeller(tx, actor, { operationId: 'application', name: 'Real native seller' }))
  await db.transaction(tx => configureSellerShipping(tx, actor, shipping()))
  const version = await db.transaction(tx => configureSellerTerms(tx, admin, terms(profile.vendorId)))
  return { actor, profile, version }
}
function deferred() { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
async function waitBlocked(pid, blocker) {
  const deadline = performance.now() + 5000
  while (performance.now() < deadline) {
    const result = await pool.query('SELECT pg_blocking_pids($1) AS blockers', [pid])
    if (result.rows[0].blockers.includes(blocker)) return
    await delay(10)
  }
  throw new Error('Expected genuine seller/account lock wait on distinct PostgreSQL connections')
}
let observed = 0
async function afterHeldEffect(effect, operation) {
  const ready = deferred(), release = deferred(), clients = []
  let first, second
  try {
    const a = await pool.connect(); clients.push(a)
    const b = await pool.connect(); clients.push(b)
    const pidA = (await a.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    const pidB = (await b.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    assert.notEqual(pidA, pidB)
    const wrap = client => withTransactionIdentity(drizzle(client, { schema: marketplaceSettlementSchema }))
    let original
    first = wrap(a).transaction(async tx => { original = await effect(tx); ready.resolve(); await release.promise })
    await Promise.race([ready.promise, first.then(() => { throw new Error('Effect unexpectedly finished before its lock was held') })])
    second = operation(wrap(b)).then(value => ({ ok: true, value }), error => ({ ok: false, error }))
    await waitBlocked(pidB, pidA)
    release.resolve(); await first
    const result = await second
    observed++
    return { original, result }
  } finally {
    release.resolve()
    await Promise.allSettled([first, second].filter(Boolean))
    for (const client of clients) client.release()
  }
}
try {
  {
    const actor = { userId: crypto.randomUUID(), capabilities: [] }, input = { operationId: 'single-application', name: 'Concurrent Seller' }
    const result = await afterHeldEffect(tx => applySeller(tx, actor, input), q => q.transaction(tx => applySeller(tx, actor, input)))
    assert.equal(result.result.ok, true, result.result.error)
    assert.deepEqual(result.result.value, result.original)
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM vendor WHERE owner_user_id=$1', [actor.userId])).rows[0].n, 1)
    assert.equal(await getSellerProfile(db, { userId: crypto.randomUUID(), capabilities: [], vendorId: result.original.vendorId }), null)
  }
  {
    const actor = { userId: crypto.randomUUID(), capabilities: [] }
    const result = await afterHeldEffect(tx => applySeller(tx, actor, { operationId: 'one', name: 'First Seller' }),
      q => q.transaction(tx => applySeller(tx, actor, { operationId: 'two', name: 'Competing Seller' })))
    assert.equal(result.result.ok, false)
    assert.equal(result.result.error.code, 'SELLER_CONFLICT')
    assert.equal((await getSellerProfile(db, actor)).name, 'First Seller')
  }
  {
    const context = await configured()
    const result = await afterHeldEffect(tx => configureSellerTerms(tx, admin, terms(context.profile.vendorId, 'v2', 1500)),
      q => q.transaction(tx => configureSellerTerms(tx, admin, terms(context.profile.vendorId, 'v3', 1700))))
    assert.equal(result.result.ok, true, result.result.error)
    assert.notEqual(result.original.id, result.result.value.id)
    assert.equal((await getSellerProfile(db, context.actor)).settlementPolicyRef, result.result.value.id)
    assert.deepEqual(await db.transaction(tx => configureSellerTerms(tx, admin, terms(context.profile.vendorId, 'v2', 1500))), result.original)
    assert.equal((await getSellerProfile(db, context.actor)).settlementPolicyRef, result.result.value.id)
  }
  {
    const context = await configured(), input = { vendorId: context.profile.vendorId, operationId: 'approve-once', action: 'approve', reason: 'Verified native records' }
    const result = await afterHeldEffect(tx => reviewSeller(tx, admin, input), q => q.transaction(tx => reviewSeller(tx, admin, input)))
    assert.equal(result.result.ok, true, result.result.error)
    assert.deepEqual(result.original, result.result.value)
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM seller_review WHERE vendor_id=$1', [context.profile.vendorId])).rows[0].n, 1)
    const reader = createMarketplaceVendorReader()
    const [facts] = await db.transaction(tx => reader.lockVendors(tx, [context.profile.vendorId]))
    assert.equal(facts.settlementPolicyRef, context.version.id)
    assert.equal(facts.merchandiseFeeBasisPoints, 2000)
    assert.equal(facts.services.find(item => item.id === 'delivery').amountMinor, 119n)
  }
  {
    const context = await configured()
    await db.transaction(tx => reviewSeller(tx, admin, { vendorId: context.profile.vendorId, operationId: 'approve', action: 'approve', reason: 'Verified' }))
    const result = await afterHeldEffect(tx => reviewSeller(tx, admin, { vendorId: context.profile.vendorId, operationId: 'suspend', action: 'suspend', reason: 'Under review' }),
      q => q.transaction(tx => configureSellerShipping(tx, context.actor, shipping(999n))))
    assert.equal(result.result.ok, false)
    assert.equal(result.result.error.code, 'SELLER_INVALID_STATE')
    assert.equal((await getSellerProfile(db, context.actor)).services.find(item => item.id === 'delivery').amountMinor, 119n)
  }
  {
    const context = await configured()
    await db.transaction(tx => reviewSeller(tx, admin, { vendorId: context.profile.vendorId, operationId: 'approve', action: 'approve', reason: 'Verified' }))
    const account = await db.transaction(tx => openAccount(tx, { ownerRef: context.actor.userId, purpose: `seller:${context.profile.vendorId}`, currency: 'EUR', kind: 'cash' }))
    const owned = { accountId: account.id, ownerRef: context.actor.userId }
    await db.transaction(tx => creditAccount(tx, { ...owned, operationId: 'native-earned', amountMinor: 1000n, currency: 'EUR',
      sourceType: 'order', sourceId: 'native-source', matureAt: new Date(0), withdrawableAt: new Date(0) }))
    await db.insert(sellerAccountLink).values({ vendorId: context.profile.vendorId, currency: 'EUR', accountId: account.id,
      ownerUserId: context.actor.userId, createdAt: new Date() })
    const result = await afterHeldEffect(tx => reviewSeller(tx, admin, { vendorId: context.profile.vendorId, operationId: 'suspend', action: 'suspend', reason: 'Original source review' }),
      q => q.transaction(tx => reserveAccountFunds(tx, { ...owned, operationId: 'blocked-payout', amountMinor: 100n, currency: 'EUR', use: 'payout' })))
    assert.equal(result.result.ok, false)
    assert.equal(result.result.error.code, 'ACCOUNT_FROZEN')
    const preserved = await getAccountBalance(db, owned)
    assert.equal(preserved.account.status, 'frozen')
    assert.equal(preserved.maturedMinor, 1000n)
    assert.equal(preserved.withdrawableMinor, 1000n)
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM ledger_account_reservation WHERE account_id=$1', [account.id])).rows[0].n, 0)
  }
  const all = await listSellerApplications(db, admin, { limit: 100 })
  assert.ok(all.items.length >= 6)
  const before = await getAdminSellerProfile(db, admin, all.items[0].vendorId)
  await pushSchema(db); await pushMarketplaceSettlementSchema(db); await pushMarketplaceSettlementSchema(db)
  assert.deepEqual(await getAdminSellerProfile(db, admin, all.items[0].vendorId), before)
  assert.equal(observed, 6)
  console.log('SMOKE PASS: marketplace seller profiles public entrypoints, six observed PostgreSQL application/terms/review/account interleavings, immutable audit replay, real service configuration and suspension before payout')
} finally { await harness.stop() }
