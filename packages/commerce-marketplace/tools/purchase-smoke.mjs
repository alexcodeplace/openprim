import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { drizzle } from 'drizzle-orm/node-postgres'
import { eq, sql } from 'drizzle-orm'
import { withTransactionIdentity } from '@openprim/db'
import { product, variantPrice } from '@openprim/commerce-catalog'
import { inventoryItem, stockReservation } from '@openprim/commerce-inventory'
import { order } from '@openprim/commerce-orders'
import { getOrderFinance, requestOrderRefund, claimOrderRefundDispatch } from '@openprim/commerce-orders/finance'
import { createPromotion, promo } from '@openprim/commerce-promotions'
import { openAccount, creditAccount, getAccountBalance } from '@openprim/ledger/accounts'
import { enrollAffiliate, createProgramLink, recordProgramClick } from '@openprim/commerce-marketplace/programs'
import { createJobs, pushSchema as pushJobs } from '@openprim/jobs'
import { outboxTable } from '@openprim/jobs/outbox'
import { preparePurchase, claimPurchaseCharge, recordPurchaseOutcome, cancelReadyPurchase, getPurchase, getBuyerPurchaseByOperation,
  recordPurchaseRefundOutcome, advancePurchaseShipment, queuePurchaseReconciliation, reconcilePurchasePrograms,
  getPurchaseProgramResults, purchaseSession, PURCHASE_CHANGED_EVENT, purchaseChangedEventSchema, pushPurchaseSchema } from '@openprim/commerce-marketplace/purchase'
import { system } from '@openprim/util/actor'
import { nativeSchema, nativePurchaseFixture, composition, client, listing, input, visitor, registeredFriend } from './purchase-proof-fixture.mjs'

const harness = await nativePurchaseFixture()
const { db, pool } = harness
let observed = 0
async function contend(lock, params, operations) {
  const clients = [], promises = []
  let blocker, active = false
  try {
    blocker = await pool.connect(); clients.push(blocker)
    await blocker.query('BEGIN'); active = true
    await blocker.query(lock, params)
    const blockerPid = (await blocker.query('SELECT pg_backend_pid() AS id')).rows[0].id
    const pids = []
    for (const operation of operations) {
      const connection = await pool.connect(); clients.push(connection)
      pids.push((await connection.query('SELECT pg_backend_pid() AS id')).rows[0].id)
      promises.push(operation(withTransactionIdentity(drizzle(connection, { schema: nativeSchema })))
        .then(value => ({ ok: true, value }), error => ({ ok: false, error })))
    }
    assert.equal(new Set([blockerPid, ...pids]).size, operations.length + 1)
    let blocked = false
    const deadline = performance.now() + 5000
    while (performance.now() < deadline) {
      const waits = await pool.query(`WITH RECURSIVE waits(root,pid) AS (
        SELECT unnest($1::int[]),unnest($1::int[]) UNION SELECT root,unnest(pg_blocking_pids(pid)) FROM waits
      ) SELECT count(DISTINCT root)::integer AS n FROM waits WHERE pid=$2`, [pids, blockerPid])
      if (waits.rows[0].n === pids.length) { blocked = true; break }
      await delay(10)
    }
    assert.equal(blocked, true, 'Each competing purchase must actually block on the shared locked source')
    await blocker.query('COMMIT'); active = false
    observed++
    return Promise.all(promises)
  } finally {
    if (active) await blocker.query('ROLLBACK')
    await Promise.allSettled(promises)
    for (const connection of clients) connection.release()
  }
}
const lockBuyer = 'SELECT id FROM purchase_proof_client WHERE id=$1 FOR UPDATE'
const prepare = (q, buyer, request, config = composition(), proof = visitor) => q.transaction(tx => preparePurchase(tx, config, buyer, request, proof))
const claim = (q, buyer, purchase, config = composition()) => q.transaction(tx => claimPurchaseCharge(tx, config, buyer, purchase.id))
async function paymentEvidence(purchase) {
  const reference = `receipt-${purchase.id}`
  await pool.query('INSERT INTO purchase_proof_receipt VALUES($1,$2,$3,$4,$5,$6)',
    [reference, purchase.orderId, 'native-receipts', purchase.externalMinor.toString(), purchase.currency, new Date()])
  const row = (await pool.query('SELECT * FROM purchase_proof_receipt WHERE id=$1 AND order_id=$2', [reference, purchase.orderId])).rows[0]
  assert.ok(row)
  return { kind: 'provider', provider: row.provider, providerRef: row.id, amountMinor: BigInt(row.amount_minor), currency: row.currency, settledAt: row.settled_at }
}
try {
  {
    const buyer = await client(db), other = await client(db), item = await listing(db), request = input([item])
    const original = await db.transaction(async tx => {
      const value = await preparePurchase(tx, composition(), buyer, request, visitor)
      assert.deepEqual(await getBuyerPurchaseByOperation(tx, buyer, request.operationId), value)
      assert.equal(await getBuyerPurchaseByOperation(db, buyer, request.operationId), null, 'Other connections cannot read the uncommitted source')
      return value
    })
    assert.deepEqual(await getBuyerPurchaseByOperation(db, buyer, request.operationId), original)
    assert.equal(await getBuyerPurchaseByOperation(db, { ...other, capabilities: ['orders.manage'] }, request.operationId), null)
    await claim(db, buyer, original)
    const evidence = await paymentEvidence(original)
    const paid = await db.transaction(tx => recordPurchaseOutcome(tx, composition(), original.id, { kind: 'paid', evidence }))
    const before = (await pool.query('SELECT count(*)::integer AS n FROM purchase_session')).rows[0].n
    assert.deepEqual(await getBuyerPurchaseByOperation(db, buyer, request.operationId), paid)
    assert.deepEqual(await getBuyerPurchaseByOperation(db, buyer, request.operationId), paid)
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM purchase_session')).rows[0].n, before)
    console.log('SMOKE PASS: original buyer operation public recovery, actual uncommitted/committed PostgreSQL visibility, foreign-admin null and no source/provider replay effects')
  }
  {
    const buyer = await client(db), item = await listing(db), request = input([item])
    const results = await contend(lockBuyer, [buyer.userId], [q => prepare(q, buyer, request), q => prepare(q, buyer, request)])
    assert.ok(results.every(result => result.ok), results.find(result => !result.ok)?.error)
    assert.deepEqual(results[0].value, results[1].value)
    assert.equal(results[0].value.totalMinor, 1309n)
    assert.equal((await db.select().from(stockReservation).where(eq(stockReservation.variantId, item.variantId))).length, 1)
    assert.equal(await getPurchase(db, await client(db), results[0].value.id), null)
  }
  {
    const one = await client(db), two = await client(db), last = await listing(db, 1)
    const before = (await db.select().from(order)).length
    const results = await contend('SELECT sku_id FROM inventory_item WHERE sku_id=$1 FOR UPDATE', [last.variantId], [
      q => prepare(q, one, input([last])), q => prepare(q, two, input([last])),
    ])
    assert.equal(results.filter(result => result.ok).length, 1)
    assert.equal((await db.select().from(order)).length, before + 1)
    assert.equal((await db.select().from(stockReservation).where(eq(stockReservation.variantId, last.variantId))).length, 1)
  }
  {
    const one = await client(db), two = await client(db), item = await listing(db)
    const campaign = await db.transaction(tx => createPromotion(tx, { vendorId: null }, { operationId: 'native-last-coupon',
      definition: { code: 'NATIVE_LAST', kind: 'percentage', percent: 10, scope: { kind: 'all' }, eligibility: {}, active: true, maxUses: 1 }, recipientUserIds: [] }))
    const candidate = () => ({ ...input([item]), promotion: { code: campaign.promotion.code, vendorId: null } })
    const before = (await db.select().from(order)).length
    const results = await contend('SELECT id FROM promo WHERE id=$1 FOR UPDATE', [campaign.promotion.id], [
      q => prepare(q, one, candidate()), q => prepare(q, two, candidate()),
    ])
    assert.equal(results.filter(result => result.ok).length, 1)
    assert.equal((await db.select().from(order)).length, before + 1)
    assert.equal((await db.select().from(promo).where(eq(promo.id, campaign.promotion.id)))[0].uses, 1)
  }
  {
    const buyer = await client(db), item = await listing(db), view = await prepare(db, buyer, input([item]))
    const results = await contend(lockBuyer, [buyer.userId], [q => claim(q, buyer, view), q => claim(q, buyer, view)])
    assert.ok(results.every(result => result.ok), results.find(result => !result.ok)?.error)
    assert.equal(results.filter(result => result.value !== null).length, 1)
    assert.equal((await db.select().from(stockReservation).where(eq(stockReservation.variantId, item.variantId)))[0].committedAt instanceof Date, true)
    await db.transaction(tx => recordPurchaseOutcome(tx, composition(), view.id, { kind: 'unknown' }))
    await assert.rejects(db.transaction(tx => cancelReadyPurchase(tx, composition(), buyer, view.id)), error => error.code === 'PURCHASE_INVALID_STATE')
    assert.equal(await claim(db, buyer, view), null)
  }
  {
    const buyer = await client(db), item = await listing(db), view = await prepare(db, buyer, input([item]))
    const results = await contend(lockBuyer, [buyer.userId], [
      q => claim(q, buyer, view), q => q.transaction(tx => cancelReadyPurchase(tx, composition(), buyer, view.id)),
    ])
    const current = await getPurchase(db, buyer, view.id)
    if (current.state === 'cancelled') {
      assert.equal(results[1].ok, true)
      assert.equal(results[0].ok, true); assert.equal(results[0].value, null)
    } else {
      assert.equal(current.state, 'committed'); assert.equal(results[0].ok, true)
      assert.equal(results[1].ok, false); assert.equal(results[1].error.code, 'PURCHASE_INVALID_STATE')
    }
  }

  const buyer = await client(db), first = await listing(db), second = await listing(db), beneficiary = await client(db)
  const config = composition()
  config.markets[0].programKeys = ['native-partners']
  config.programs = [{ programKey: 'native-partners', source: 'receipt', budgetBasisPoints: 5000,
    policy: { programKey: 'native-partners', version: 'v1', kind: 'affiliate', currency: 'EUR', attributionModel: 'last-click',
      firstPurchaseOnly: false, maxOrdersPerBuyer: 2, earningWindowSeconds: 86400, accountPurpose: 'partner-cash', accountKind: 'cash',
      maturityAnchor: 'paid', holdSeconds: 0, withdrawalAnchor: 'confirmed', withdrawalDelaySeconds: 0 } }]
  await db.transaction(tx => enrollAffiliate(tx, beneficiary, { accepted: true, termsVersion: 'native-terms' }))
  const link = await db.transaction(tx => createProgramLink(tx, beneficiary, { operationId: 'native-link', programKey: 'native-partners', kind: 'affiliate', targetPath: '/native-shop' }))
  const click = await db.transaction(tx => recordProgramClick(tx, { code: link.code, operationId: 'native-click', visitorRef: visitor.visitorRef, windowSeconds: 86400,
    security: { ipHash: 'fedcba9876543210', refererUrl: 'https://publisher.example/article', userAgent: 'NativeConsumer', country: 'DE',
      secFetch: { secFetchMode: 'navigate', secFetchDest: 'document', secFetchSite: 'cross-site' },
      settings: { allowedCountries: ['DE'], couponDomains: [], brandKeywordBlocklist: [], disallowedRefererHosts: [] } } }))
  assert.equal(click.accepted, true)
  const account = await db.transaction(async tx => {
    const opened = await openAccount(tx, { ownerRef: buyer.userId, purpose: 'customer-credit', kind: 'credit', currency: 'EUR' })
    await creditAccount(tx, { accountId: opened.id, ownerRef: buyer.userId, operationId: 'native-credit', amountMinor: 2000n,
      currency: 'EUR', sourceType: 'native-proof', sourceId: 'principal', matureAt: new Date(0), withdrawableAt: null })
    return { accountId: opened.id, ownerRef: buyer.userId }
  })
  const view = await prepare(db, buyer, { ...input([first, second]), credit: { accountId: account.accountId, amountMinor: 701n } }, config,
    { visitorRef: visitor.visitorRef, receipts: [{ programKey: 'native-partners', receiptId: click.receiptId }] })
  assert.equal(view.totalMinor, 2618n); assert.equal(view.externalMinor, 1917n)
  await claim(db, buyer, view, config)
  await db.transaction(tx => recordPurchaseOutcome(tx, config, view.id, { kind: 'unknown' }))
  await db.update(product).set({ title: 'Changed after commitment', status: 'archived' }).where(eq(product.id, first.productId))
  await db.update(variantPrice).set({ amount: 999999n }).where(eq(variantPrice.variantId, first.variantId))
  await pool.query('UPDATE purchase_proof_client SET enabled=false WHERE id=$1', [buyer.userId])
  const evidence = await paymentEvidence(view)
  let paid
  {
    const results = await contend(lockBuyer, [buyer.userId], [
      q => q.transaction(tx => recordPurchaseOutcome(tx, config, view.id, { kind: 'paid', evidence })),
      q => q.transaction(tx => recordPurchaseOutcome(tx, config, view.id, { kind: 'paid', evidence })),
    ])
    assert.ok(results.every(result => result.ok), results.find(result => !result.ok)?.error)
    assert.deepEqual(results[0].value, results[1].value); paid = results[0].value
    assert.equal(paid.lines[0].title, 'Original native item'); assert.equal(paid.totalMinor, 2618n)
    assert.equal(paid.shipments.length, 2)
    assert.equal((await getAccountBalance(db, account)).maturedMinor, 1299n)
    for (const item of [first, second]) assert.equal((await db.select().from(inventoryItem).where(eq(inventoryItem.variantId, item.variantId)))[0].quantitySold, 1)
  }
  {
    const before = (await db.select().from(outboxTable)).length
    const results = await contend(lockBuyer, [buyer.userId], [
      q => q.transaction(tx => queuePurchaseReconciliation(tx, config, view.id, { kind: 'paid' })),
      q => q.transaction(tx => queuePurchaseReconciliation(tx, config, view.id, { kind: 'paid' })),
    ])
    assert.ok(results.every(result => result.ok), results.find(result => !result.ok)?.error)
    assert.equal(results[0].value, results[1].value)
    assert.equal((await db.select().from(outboxTable)).length, before)
    await pushJobs(db)
    const jobs = createJobs({ db, outbox: true, handlers: { [PURCHASE_CHANGED_EVENT]: { schema: purchaseChangedEventSchema,
      run: async payload => { await db.transaction(tx => reconcilePurchasePrograms(tx, config, payload.purchaseId)) } } } })
    assert.equal((await jobs.run()).failed, 0)
    const [event] = await db.select().from(outboxTable).where(eq(outboxTable.id, results[0].value))
    assert.ok(event.processedAt)
    assert.deepEqual(await jobs.run(), { done: 0, failed: 0 })
    const rewards = await getPurchaseProgramResults(db, buyer, view.id)
    assert.equal(rewards.conversions[0].creditedMinor, 20n)
    assert.equal(rewards.conversions[0].withdrawableAt, null)
  }
  for (const parcel of paid.shipments) {
    const listing = parcel.vendorId === first.vendorId ? first : second
    const seller = { userId: listing.owner.userId, capabilities: [], vendorId: listing.vendorId }
    await db.transaction(tx => advancePurchaseShipment(tx, config, seller, { purchaseId: view.id, shipmentId: parcel.shipmentId, operationId: 'dispatch', command: { kind: 'dispatch' } }))
    await db.transaction(tx => advancePurchaseShipment(tx, config, seller, { purchaseId: view.id, shipmentId: parcel.shipmentId, operationId: 'delivered', command: { kind: 'delivery-reported' } }))
  }
  assert.equal((await db.transaction(tx => reconcilePurchasePrograms(tx, config, view.id))).conversions[0].withdrawableAt, null)
  for (const parcel of paid.shipments) await db.transaction(tx => advancePurchaseShipment(tx, config, buyer,
    { purchaseId: view.id, shipmentId: parcel.shipmentId, operationId: 'received', command: { kind: 'confirm-receipt' } }))
  assert.ok((await db.transaction(tx => reconcilePurchasePrograms(tx, config, view.id))).conversions[0].withdrawableAt instanceof Date)
  {
    const finance = await getOrderFinance(db, system, view.orderId)
    const refund = await db.transaction(tx => requestOrderRefund(tx, system, { orderId: view.orderId,
      operationId: 'return-original', items: finance.items.filter(item => item.totalMinor > 0n).map(item => ({ itemId: item.id, amountMinor: item.totalMinor })) }))
    await db.transaction(tx => claimOrderRefundDispatch(tx, refund.id))
    const receipt = { kind: 'refunded', provider: 'native-receipts', providerRef: `refund-${refund.id}`, amountMinor: refund.externalMinor, currency: refund.currency }
    const results = await contend(lockBuyer, [buyer.userId], [
      q => q.transaction(tx => recordPurchaseRefundOutcome(tx, config, view.id, refund.id, receipt)),
      q => q.transaction(tx => recordPurchaseRefundOutcome(tx, config, view.id, refund.id, receipt)),
    ])
    assert.ok(results.every(result => result.ok), results.find(result => !result.ok)?.error)
    assert.deepEqual(results[0].value, results[1].value)
    assert.equal((await getAccountBalance(db, account)).maturedMinor, 2000n)
    assert.equal((await getAccountBalance(db, account)).lifetimeEarnedMinor, 2000n)
    const rewards = await db.transaction(tx => reconcilePurchasePrograms(tx, config, view.id))
    assert.equal(rewards.conversions[0].reversedMinor, 20n)
    assert.equal((await db.select().from(order).where(eq(order.id, view.orderId)))[0].status, 'refunded')
    assert.equal((await getPurchase(db, buyer, view.id)).state, 'paid')
  }
  {
    const referrer = await client(db), sale = await listing(db)
    const signup = await registeredFriend(db, referrer)
    assert.equal(signup.grant.bindingState, 'accepted')
    const configured = composition()
    configured.markets[0].programKeys = ['native-friends']
    configured.programs = [{ programKey: 'native-friends', source: 'signup', budgetBasisPoints: 5000, policy: { ...signup.policy, version: 'new-market-v2' } }]
    configured.commission = { resolve(request) {
      assert.equal(request.context.programKey, 'native-friends')
      assert.equal(request.context.policyVersion, 'original-v1')
      assert.equal(request.context.lineId, sale.variantId)
      return request.amountPaidMinor / 100n
    } }
    const purchase = await prepare(db, signup.buyer, input([sale]), configured,
      { visitorRef: 'different_browser_no_signup_cookie_001', receipts: [] })
    const before = await getPurchaseProgramResults(db, signup.buyer, purchase.id)
    assert.equal(before.conversions[0].beneficiaryUserId, referrer.userId)
    assert.equal(before.conversions[0].nominalMinor, 10n)
    await claim(db, signup.buyer, purchase, configured)
    const proof = await paymentEvidence(purchase)
    await db.transaction(tx => recordPurchaseOutcome(tx, configured, purchase.id, { kind: 'paid', evidence: proof }))
    const result = await db.transaction(tx => reconcilePurchasePrograms(tx, configured, purchase.id))
    const credit = result.conversions[0]
    assert.equal(credit.creditedMinor, 10n)
    assert.equal(credit.withdrawableAt, null)
    const balance = await getAccountBalance(db, { accountId: credit.accountId, ownerRef: referrer.userId })
    assert.equal(balance.account.kind, 'credit')
    assert.equal(balance.maturedMinor, 10n)
  }
  await pushPurchaseSchema(db)
  assert.equal((await db.select().from(purchaseSession)).some(row => row.state === 'preparing'), false)
  assert.equal(observed, 8)
  console.log('SMOKE PASS: complete purchase public exports, eight observed PostgreSQL races, last stock/coupon, exact original split tender, delayed settlement, durable program events, buyer-confirmed withdrawal, full original-source refund and cookie-independent signup credit')
} finally { await harness.stop() }
