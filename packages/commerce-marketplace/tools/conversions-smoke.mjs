import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq, sql } from 'drizzle-orm'
import { withTransactionIdentity } from '@openprim/db'
import { getAccountBalance, matureAccountCredits, reserveAccountFunds, assertAccountPayoutReady,
  restoreAccountFunds, consumeAccountReservation, setAccountStatus } from '@openprim/ledger/accounts'
import { enrollAffiliate, createProgramLink, recordProgramClick, setAffiliateEnrollmentStatus } from '@openprim/commerce-marketplace/programs'
import { resetAdaptersForTest, resetFraudAdapterRegistrationForTest } from '@openprim/affiliate/fraud'
import { freezeProgramConversion, reconcileProgramConversion, getProgramConversion, listProgramConversions,
  pushProgramConversionsSchema, programBuyerUsage } from '@openprim/commerce-marketplace/conversions'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'
import { schema, prepare, reader, fraudHost, users, purchases, paymentReceipts, confirmations, refunds,
  addUser, addPurchase, setPaid, setConfirmed, recordRefund } from './conversion-proof-source.mjs'

const driverWarnings = []
const onDriverWarning = warning => {
  if (warning.message.includes('client.query()') && warning.message.includes('already executing')) driverWarnings.push(warning.message)
}
process.on('warning', onDriverWarning)
resetAdaptersForTest()
resetFraudAdapterRegistrationForTest()
const harness = await startNativeProofDatabase(schema, prepare)
const { db, pool } = harness
const commission = { resolve: ({ amountPaidMinor }) => amountPaidMinor / 10n }
const deps = { source: reader, fraudHost, fraudConfig: {} }
let interleavings = 0
function policy(patch = {}) {
  return { programKey: 'partners', version: 'proof-v1', kind: 'affiliate', currency: 'USD', attributionModel: 'last-click',
    firstPurchaseOnly: false, maxOrdersPerBuyer: 2, earningWindowSeconds: 86400,
    accountPurpose: 'affiliate-earnings', accountKind: 'cash', maturityAnchor: 'paid', holdSeconds: 0,
    withdrawalAnchor: 'confirmed', withdrawalDelaySeconds: 0, ...patch }
}
const target = (conversion, buyerUserId) => ({ conversionId: conversion.id, checkoutId: conversion.checkoutId, buyerUserId })
const accountTarget = (conversion, ownerRef) => ({ accountId: conversion.accountId, ownerRef })
async function freeze(checkoutId, buyerUserId, beneficiary, seller, config = policy()) {
  if (config.kind === 'affiliate') await db.transaction(tx => enrollAffiliate(tx, { userId: beneficiary, capabilities: [] }, { accepted: true, termsVersion: 'proof-terms' }))
  const link = await db.transaction(tx => createProgramLink(tx, { userId: beneficiary, capabilities: [] }, {
    operationId: crypto.randomUUID(), programKey: config.programKey, kind: config.kind, targetPath: '/products/native-proof',
  }))
  const visitorRef = `proof_visitor_${crypto.randomUUID()}`
  const click = await db.transaction(tx => recordProgramClick(tx, { code: link.code, visitorRef, operationId: crypto.randomUUID(), windowSeconds: 86400,
    security: { ipHash: '0123456789abcdef', refererUrl: 'https://publisher.example/article', userAgent: 'NativeProofBrowser', country: 'US',
      secFetch: { secFetchMode: 'navigate', secFetchDest: 'document', secFetchSite: 'cross-site' },
      settings: { allowedCountries: ['US'], brandKeywordBlocklist: [], disallowedRefererHosts: [], couponDomains: [] } },
  }))
  assert.equal(click.accepted, true)
  await addPurchase(db, checkoutId, buyerUserId, seller, config.programKey)
  const input = { checkoutId, buyerUserId, receiptId: click.receiptId, visitorRef, policy: config }
  const conversion = await db.transaction(tx => freezeProgramConversion(tx, { source: reader, commission }, input))
  assert.equal(conversion.nominalMinor, 199n)
  assert.equal(conversion.state, 'frozen')
  return conversion
}
const reconcile = (database, conversion, buyerUserId) => database.transaction(tx => reconcileProgramConversion(tx, deps, target(conversion, buyerUserId)))
async function waitBlocked(pids, blocker) {
  const deadline = performance.now() + 5000
  while (performance.now() < deadline) {
    const result = await pool.query(`WITH RECURSIVE waits(root,pid) AS (
      SELECT unnest($1::int[]),unnest($1::int[]) UNION SELECT root,unnest(pg_blocking_pids(pid)) FROM waits
    ) SELECT count(DISTINCT root)::integer AS count FROM waits WHERE pid=$2`, [pids, blocker])
    if (result.rows[0].count === pids.length) return
    await delay(10)
  }
  throw new Error('Expected real source/account contention on distinct PostgreSQL connections')
}
async function contend(lock, params, operations, mutate) {
  const clients = [], outcomes = []
  let blocker, open = false
  try {
    blocker = await pool.connect(); clients.push(blocker)
    await blocker.query('BEGIN'); open = true
    await blocker.query(lock, params)
    if (mutate) await mutate(blocker)
    const blockerPid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    const pids = []
    for (const operation of operations) {
      const client = await pool.connect(); clients.push(client)
      pids.push((await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid)
      outcomes.push(operation(withTransactionIdentity(drizzle(client, { schema })))
        .then(value => ({ ok: true, value }), error => ({ ok: false, error })))
    }
    assert.equal(new Set([blockerPid, ...pids]).size, operations.length + 1)
    await waitBlocked(pids, blockerPid)
    await blocker.query('COMMIT'); open = false
    const results = await Promise.all(outcomes)
    interleavings++
    return results
  } finally {
    if (open) await blocker.query('ROLLBACK')
    await Promise.allSettled(outcomes)
    for (const client of clients) client.release()
  }
}
const sourceLock = 'SELECT id FROM conversion_proof_user WHERE id=$1 FOR UPDATE'
const accountLock = 'SELECT id FROM ledger_account WHERE id=$1 FOR UPDATE'

try {
  const beneficiary = await addUser(db), secondBeneficiary = await addUser(db), seller = await addUser(db)
  let first, firstBuyer
  {
    firstBuyer = await addUser(db)
    first = await freeze('duplicate-paid', firstBuyer, beneficiary, seller)
    await setPaid(db, first.checkoutId)
    const results = await contend(sourceLock, [firstBuyer], [q => reconcile(q, first, firstBuyer), q => reconcile(q, first, firstBuyer)])
    assert.ok(results.every(result => result.ok), results.find(result => !result.ok)?.error)
    assert.deepEqual(results[0].value, results[1].value)
    first = results[0].value
    assert.equal(first.creditedMinor, 199n)
    assert.equal(first.withdrawableAt, null)
    assert.equal((await getAccountBalance(db, accountTarget(first, beneficiary))).maturedMinor, 199n)
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM ledger_account_credit WHERE source_id=$1', [first.id])).rows[0].n, 1)
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM referrals')).rows[0].n, 0)
  }
  {
    const buyer = await addUser(db)
    const config = policy({ maxOrdersPerBuyer: 1 })
    const a = await freeze('limit-a', buyer, beneficiary, seller, config)
    const b = await freeze('limit-b', buyer, secondBeneficiary, seller, config)
    await setPaid(db, a.checkoutId); await setPaid(db, b.checkoutId)
    const results = await contend(sourceLock, [buyer], [q => reconcile(q, a, buyer), q => reconcile(q, b, buyer)])
    assert.ok(results.every(result => result.ok), results.find(result => !result.ok)?.error)
    assert.equal(results.filter(result => result.value.state === 'credited').length, 1)
    assert.equal(results.find(result => result.value.state !== 'credited').value.reason, 'ORDER_LIMIT')
    const [usage] = await db.select().from(programBuyerUsage).where(and(eq(programBuyerUsage.programKey, 'partners'), eq(programBuyerUsage.buyerUserId, buyer)))
    assert.equal(usage.qualifyingOrders, 1)
  }
  {
    const buyer = await addUser(db)
    const conversion = await freeze('refund-before-credit', buyer, beneficiary, seller)
    await setPaid(db, conversion.checkoutId)
    const results = await contend(sourceLock, [buyer], [q => reconcile(q, conversion, buyer), q => reconcile(q, conversion, buyer)], async client => {
      await client.query('INSERT INTO conversion_proof_refund(ref,checkout_id,line_id,amount_minor) VALUES ($1,$2,$3,$4)',
        ['pre-refund-a', conversion.checkoutId, 'refund-before-credit-a', '1001'])
      await client.query('INSERT INTO conversion_proof_refund(ref,checkout_id,line_id,amount_minor) VALUES ($1,$2,$3,$4)',
        ['pre-refund-b', conversion.checkoutId, 'refund-before-credit-b', '999'])
    })
    assert.ok(results.every(result => result.ok), results.find(result => !result.ok)?.error)
    assert.ok(results.every(result => result.value.state === 'reversed' && result.value.creditedMinor === 0n))
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM ledger_account_credit WHERE source_id=$1', [conversion.id])).rows[0].n, 0)
  }
  {
    const buyer = await addUser(db), owner = await addUser(db)
    const frozen = await freeze('refund-pending', buyer, owner, seller, policy({ holdSeconds: 3600 }))
    await setPaid(db, frozen.checkoutId)
    const credit = await reconcile(db, frozen, buyer)
    assert.equal((await getAccountBalance(db, accountTarget(credit, owner))).pendingMinor, 199n)
    const results = await contend(sourceLock, [buyer], [q => reconcile(q, credit, buyer), q => reconcile(q, credit, buyer)], client =>
      client.query('INSERT INTO conversion_proof_refund(ref,checkout_id,line_id,amount_minor) VALUES ($1,$2,$3,$4)',
        ['partial-pending', credit.checkoutId, 'refund-pending-a', '501']))
    assert.ok(results.every(result => result.ok), results.find(result => !result.ok)?.error)
    assert.ok(results.every(result => result.value.reversedMinor === 50n))
    assert.equal((await getAccountBalance(db, accountTarget(credit, owner))).pendingMinor, 149n)
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM ledger_account_reversal WHERE credit_id=$1', [credit.creditId])).rows[0].n, 1)
  }
  {
    await setConfirmed(db, first.checkoutId)
    const results = await contend(accountLock, [first.accountId], [q => reconcile(q, first, firstBuyer), q => reconcile(q, first, firstBuyer)])
    assert.ok(results.every(result => result.ok), results.find(result => !result.ok)?.error)
    assert.deepEqual(results[0].value, results[1].value)
    first = results[0].value
    assert.ok(first.withdrawableAt instanceof Date)
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM ledger_account_authorization WHERE credit_id=$1', [first.creditId])).rows[0].n, 1)
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM ledger_account_credit WHERE source_id=$1', [first.id])).rows[0].n, 1)
  }
  {
    const buyer = await addUser(db), owner = await addUser(db)
    const frozen = await freeze('refund-payout', buyer, owner, seller)
    await setPaid(db, frozen.checkoutId)
    let credit = await reconcile(db, frozen, buyer)
    await setConfirmed(db, frozen.checkoutId)
    credit = await reconcile(db, credit, buyer)
    await db.transaction(tx => matureAccountCredits(tx, accountTarget(credit, owner), 100))
    await recordRefund(db, frozen.checkoutId, 'partners', 'payout-refund', { 'refund-payout-a': 1001n, 'refund-payout-b': 999n })
    const owned = accountTarget(credit, owner)
    const results = await contend(accountLock, [credit.accountId], [
      q => q.transaction(tx => reserveAccountFunds(tx, { ...owned, operationId: 'native-payout-race', amountMinor: 100n, currency: 'USD', use: 'payout' })),
      q => reconcile(q, credit, buyer),
    ])
    assert.equal(results[1].ok, true, results[1].error)
    assert.equal(results[1].value.reversedMinor, 199n)
    if (results[0].ok) {
      const reservation = results[0].value
      await assert.rejects(db.transaction(tx => assertAccountPayoutReady(tx, owned, reservation.id)))
      await db.transaction(tx => restoreAccountFunds(tx, { ...owned, reservationId: reservation.id,
        operationId: 'release-unpayable-claim', amountMinor: 100n, currency: 'USD' }))
    }
    const balance = await getAccountBalance(db, owned)
    assert.equal(balance.maturedMinor, 0n)
    assert.equal(balance.carriedDebtMinor, 0n)
    assert.equal(balance.withdrawableMinor, 0n)
  }
  {
    const buyer = await addUser(db), owner = await addUser(db)
    const frozen = await freeze('suspended-earn', buyer, owner, seller)
    await setPaid(db, frozen.checkoutId)
    const enrollment = (await pool.query('SELECT id FROM affiliate_enrollments WHERE user_id=$1', [owner])).rows[0]
    const results = await contend('SELECT id FROM affiliate_enrollments WHERE id=$1 FOR UPDATE', [enrollment.id],
      [q => reconcile(q, frozen, buyer)], client => client.query("UPDATE affiliate_enrollments SET status='suspended' WHERE id=$1", [enrollment.id]))
    assert.equal(results[0].ok, true, results[0].error)
    assert.equal(results[0].value.reason, 'MEMBERSHIP_INACTIVE')
    assert.equal(results[0].value.creditId, null)
    await db.transaction(tx => setAffiliateEnrollmentStatus(tx, { userId: beneficiary, capabilities: ['orders.manage', 'vendors.manage', 'affiliate.manage'] }, { ownerUserId: owner, status: 'active', reason: null }))
    assert.equal((await reconcile(db, frozen, buyer)).creditedMinor, 199n)
  }
  {
    const buyer = await addUser(db), owner = await addUser(db)
    const config = policy({ programKey: 'friends', kind: 'referral', firstPurchaseOnly: true, maxOrdersPerBuyer: 1,
      accountPurpose: 'referral-credit', accountKind: 'credit', withdrawalAnchor: 'never' })
    await addPurchase(db, 'older-unknown', buyer, seller, 'friends')
    await pool.query("UPDATE conversion_proof_purchase SET state='unknown',created_at=created_at-interval '1 minute' WHERE id='older-unknown'")
    const frozen = await freeze('first-pending', buyer, owner, seller, config)
    await setPaid(db, frozen.checkoutId, 'friends')
    assert.equal((await reconcile(db, frozen, buyer)).reason, 'FIRST_PURCHASE_PENDING')
    const results = await contend(sourceLock, [buyer], [q => reconcile(q, frozen, buyer), q => reconcile(q, frozen, buyer)],
      client => client.query("UPDATE conversion_proof_purchase SET state='cancelled' WHERE id='older-unknown'"))
    assert.ok(results.every(result => result.ok), results.find(result => !result.ok)?.error)
    assert.deepEqual(results[0].value, results[1].value)
    const credit = results[0].value
    assert.equal(credit.creditedMinor, 199n)
    const balance = await getAccountBalance(db, accountTarget(credit, owner))
    assert.equal(balance.account.kind, 'credit')
    assert.equal(balance.withdrawableMinor, 0n)
  }
  {
    const buyer = await addUser(db), owner = await addUser(db)
    const frozen = await freeze('spent-refund', buyer, owner, seller)
    await setPaid(db, frozen.checkoutId)
    const credit = await reconcile(db, frozen, buyer), owned = accountTarget(credit, owner)
    const reservation = await db.transaction(tx => reserveAccountFunds(tx, { ...owned, operationId: 'spend-original', amountMinor: 199n, currency: 'USD', use: 'purchase' }))
    await db.transaction(tx => consumeAccountReservation(tx, owned, reservation.id))
    await db.transaction(tx => setAccountStatus(tx, owned, 'frozen'))
    await db.transaction(tx => setAffiliateEnrollmentStatus(tx, { userId: beneficiary, capabilities: ['orders.manage', 'vendors.manage', 'affiliate.manage'] }, { ownerUserId: owner, status: 'revoked', reason: 'review' }))
    await recordRefund(db, frozen.checkoutId, 'partners', 'spent-original-refund', { 'spent-refund-a': 1001n, 'spent-refund-b': 999n })
    const reversed = await reconcile(db, frozen, buyer)
    assert.equal(reversed.reversedMinor, 199n)
    assert.equal((await getAccountBalance(db, owned)).carriedDebtMinor, 199n)
    assert.deepEqual(await reconcile(db, frozen, buyer), reversed)
    assert.equal(await getProgramConversion(db, { userId: secondBeneficiary, capabilities: [] }, reversed.id), null)
    await assert.rejects(listProgramConversions(db, { userId: secondBeneficiary, capabilities: [] }, { ownerUserId: owner, limit: 1 }), error => error.code === 'CONVERSION_NOT_FOUND')
  }
  await pushProgramConversionsSchema(db)
  assert.equal((await pool.query('SELECT count(*)::integer AS n FROM referrals')).rows[0].n, 0)
  assert.equal(interleavings, 8)
  await delay(0)
  assert.deepEqual(driverWarnings, [], 'No overlapping client queries on a single transaction connection')
  console.log('SMOKE PASS: commerce-marketplace/conversions public entrypoints, eight observed PostgreSQL source/qualification/account interleavings, genuine payment evidence, cumulative refunds, confirmation authorization and no synthetic referrals')
} finally { process.off('warning', onDriverWarning); resetAdaptersForTest(); resetFraudAdapterRegistrationForTest(); await harness.stop() }
