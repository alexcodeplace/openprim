import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { drizzle } from 'drizzle-orm/node-postgres'
import { sql } from 'drizzle-orm'
import { withTransactionIdentity } from '@openprim/db'
import { getAccountBalance } from '@openprim/ledger/accounts'
import { freezeProgramConversion, reconcileProgramConversion, pushProgramConversionsSchema } from '@openprim/commerce-marketplace/conversions'
import { issueReferralWelcome, reviewReferralWelcome, freezeSignupReferralConversion } from '@openprim/commerce-marketplace/welcome'
import { resetAdaptersForTest, resetFraudAdapterRegistrationForTest } from '@openprim/affiliate/fraud'
import { _resetVelocityMap } from '@openprim/affiliate/security'
import { processReferralEarn } from '@openprim/affiliate'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'
import { reader, fraudHost, addUser, addPurchase, setPaid, recordRefund } from './conversion-proof-source.mjs'
import { schema, prepareWelcome, register, deps as grantDeps, policy } from './welcome-proof-source.mjs'

_resetVelocityMap(); resetAdaptersForTest(); resetFraudAdapterRegistrationForTest()
const warnings = []
const onWarning = warning => { if (warning.message.includes('client.query()') && warning.message.includes('already executing')) warnings.push(warning.message) }
process.on('warning', onWarning)
const harness = await startNativeProofDatabase(schema, prepareWelcome)
const { db, pool } = harness
const commission = { resolve: ({ amountPaidMinor }) => amountPaidMinor / 10n }
const conversionDeps = { source: reader, commission }
const target = (row, userId) => ({ conversionId: row.id, checkoutId: row.checkoutId, buyerUserId: userId })
const freeze = (database, userId, checkoutId) => database.transaction(tx => freezeSignupReferralConversion(tx, conversionDeps,
  { userId, capabilities: ['affiliate.manage'] }, { checkoutId, buyerUserId: userId, programKey: 'friends' }))
const reconcile = (database, row, userId) => database.transaction(tx => reconcileProgramConversion(tx, { source: reader, fraudHost, fraudConfig: {} }, target(row, userId)))
const issue = (database, userId) => database.transaction(tx => issueReferralWelcome(tx, grantDeps, { userId, capabilities: [] }, { userId, policy: policy() }))
const review = (database, admin, grant, operationId) => database.transaction(tx => reviewReferralWelcome(tx, grantDeps, admin,
  { grantId: grant.id, operationId, action: 'retry', reason: 'Original source restored' }))
let interleavings = 0
async function waitBlocked(pids, blocker) {
  const deadline = performance.now() + 5000
  while (performance.now() < deadline) {
    const result = await pool.query(`WITH RECURSIVE waits(root,pid) AS (
      SELECT unnest($1::int[]),unnest($1::int[]) UNION SELECT root,unnest(pg_blocking_pids(pid)) FROM waits
    ) SELECT count(DISTINCT root)::integer AS count FROM waits WHERE pid=$2`, [pids, blocker])
    if (result.rows[0].count === pids.length) return
    await delay(10)
  }
  throw new Error('Signup bridge must demonstrate real distinct-connection source-lock contention')
}
async function contend(userId, operations) {
  const clients = [], outcomes = []
  let blocker, open = false
  try {
    blocker = await pool.connect(); clients.push(blocker)
    await blocker.query('BEGIN'); open = true
    await blocker.query('SELECT id FROM conversion_proof_user WHERE id=$1 FOR UPDATE', [userId])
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
try {
  const referrer = await addUser(db), seller = await addUser(db), admin = { userId: await addUser(db), capabilities: ['orders.manage', 'vendors.manage', 'affiliate.manage'] }
  {
    const registration = await register(db, referrer)
    const grant = await issue(db, registration.userId)
    await addPurchase(db, 'bound-primary', registration.userId, seller, 'friends')
    const outcomes = await contend(registration.userId, [q => freeze(q, registration.userId, 'bound-primary'), q => freeze(q, registration.userId, 'bound-primary')])
    assert.ok(outcomes.every(result => result.ok), outcomes.find(result => !result.ok)?.error)
    assert.deepEqual(outcomes[0].value, outcomes[1].value)
    const frozen = outcomes[0].value
    assert.equal(frozen.beneficiaryUserId, referrer); assert.equal(frozen.nominalMinor, 199n)
    const stored = (await pool.query('SELECT signup_grant_id,request_hash FROM affiliate_program_conversion WHERE id=$1', [frozen.id])).rows[0]
    assert.equal(stored.signup_grant_id, grant.id)
    // No cookie parameter is accepted here; original grant, click and referral supply the proof.
    await setPaid(db, 'bound-primary', 'friends')
    const paid = await contend(registration.userId, [q => reconcile(q, frozen, registration.userId), q => reconcile(q, frozen, registration.userId)])
    assert.ok(paid.every(result => result.ok), paid.find(result => !result.ok)?.error)
    assert.deepEqual(paid[0].value, paid[1].value)
    const earned = paid[0].value
    assert.equal(earned.creditedMinor, 199n)
    const balance = await getAccountBalance(db, { accountId: earned.accountId, ownerRef: referrer })
    assert.equal(balance.account.kind, 'credit'); assert.equal(balance.account.purpose, 'referral-credit')
    assert.equal(balance.maturedMinor, 199n); assert.equal(balance.withdrawableMinor, 0n)
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM ledger_account_credit WHERE source_id=$1', [frozen.id])).rows[0].n, 1)
    assert.deepEqual(await freeze(db, registration.userId, 'bound-primary'), earned)
    let policyCalls = 0
    const legacy = await db.transaction(tx => processReferralEarn(tx, { host: fraudHost(tx),
      policy: { resolve() { policyCalls++; return 0n } }, fraudConfig: {}, purchaseId: crypto.randomUUID(),
      buyerUserId: registration.userId, amountPaidMinor: 2000n, platformNetMinor: 500n, matureAt: new Date() }))
    assert.deepEqual(legacy, { earned: false, reason: 'MANAGED_PROGRAM' }); assert.equal(policyCalls, 0)
    await pool.query("UPDATE referrals SET status='quarantined',quarantined_at=clock_timestamp() WHERE id=$1", [grant.referralId])
    await recordRefund(db, 'bound-primary', 'friends', 'bound-refund', { 'bound-primary-a': 1001n, 'bound-primary-b': 999n })
    const reversed = await contend(registration.userId, [q => reconcile(q, frozen, registration.userId), q => reconcile(q, frozen, registration.userId)])
    assert.ok(reversed.every(result => result.ok), reversed.find(result => !result.ok)?.error)
    assert.deepEqual(reversed[0].value, reversed[1].value)
    assert.equal(reversed[0].value.reversedMinor, 199n)
    assert.equal((await getAccountBalance(db, { accountId: earned.accountId, ownerRef: referrer })).maturedMinor, 0n)
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM ledger_account_reversal WHERE credit_id=$1', [earned.creditId])).rows[0].n, 1)
    await pushProgramConversionsSchema(db)
    assert.equal((await pool.query('SELECT request_hash FROM affiliate_program_conversion WHERE id=$1', [frozen.id])).rows[0].request_hash, stored.request_hash)
  }
  {
    const registration = await register(db, referrer)
    await pool.query('UPDATE welcome_proof_settings SET unavailable=true WHERE id=1')
    const grant = await issue(db, registration.userId)
    assert.equal(grant.bindingState, 'held')
    await pool.query('UPDATE welcome_proof_settings SET unavailable=false WHERE id=1')
    await addPurchase(db, 'bound-review', registration.userId, seller, 'friends')
    const frozen = await freeze(db, registration.userId, 'bound-review')
    await setPaid(db, 'bound-review', 'friends')
    const outcomes = await contend(registration.userId, [q => review(q, admin, grant, 'clear-and-credit'), q => reconcile(q, frozen, registration.userId)])
    assert.ok(outcomes.every(result => result.ok), outcomes.find(result => !result.ok)?.error)
    assert.equal(outcomes[0].value.bindingState, 'accepted')
    assert.ok(['held', 'credited'].includes(outcomes[1].value.state))
    const earned = await reconcile(db, frozen, registration.userId)
    assert.equal(earned.creditedMinor, 199n)
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM ledger_account_credit WHERE source_id=$1', [frozen.id])).rows[0].n, 1)
    assert.equal((await pool.query('SELECT qualifying_orders FROM affiliate_program_buyer_usage WHERE buyer_user_id=$1 AND program_key=$2', [registration.userId, 'friends'])).rows[0].qualifying_orders, 1)
  }
  {
    const registration = await register(db, referrer)
    await issue(db, registration.userId)
    await addPurchase(db, 'bound-route', registration.userId, seller, 'friends')
    const receiptFreeze = database => database.transaction(tx => freezeProgramConversion(tx, conversionDeps,
      { checkoutId: 'bound-route', buyerUserId: registration.userId, receiptId: registration.receiptId,
        visitorRef: registration.visitorRef, policy: policy().reward }))
    const outcomes = await contend(registration.userId, [q => freeze(q, registration.userId, 'bound-route'), receiptFreeze])
    assert.equal(outcomes.filter(result => result.ok).length, 1)
    assert.equal(outcomes.find(result => !result.ok).error.code, 'CONVERSION_CONFLICT')
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM affiliate_program_conversion WHERE checkout_id=$1', ['bound-route'])).rows[0].n, 1)
  }
  {
    const registration = await register(db, referrer)
    await issue(db, registration.userId)
    await addPurchase(db, 'bound-failed-write', registration.userId, seller, 'friends')
    await db.execute(sql`CREATE FUNCTION fail_bridge_line() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'private-bridge-storage-detail'; END $$`)
    await db.execute(sql`CREATE TRIGGER fail_bridge_line BEFORE INSERT ON affiliate_program_conversion_line FOR EACH ROW EXECUTE FUNCTION fail_bridge_line()`)
    try {
      await assert.rejects(freeze(db, registration.userId, 'bound-failed-write'), error => error.code === 'CONVERSION_INTEGRITY' && error.message === 'CONVERSION_INTEGRITY')
      assert.equal((await pool.query('SELECT count(*)::integer AS n FROM affiliate_program_conversion WHERE checkout_id=$1', ['bound-failed-write'])).rows[0].n, 0)
      assert.equal((await pool.query('SELECT count(*)::integer AS n FROM affiliate_program_buyer_usage WHERE buyer_user_id=$1', [registration.userId])).rows[0].n, 0)
    } finally {
      await db.execute(sql`DROP TRIGGER fail_bridge_line ON affiliate_program_conversion_line`)
      await db.execute(sql`DROP FUNCTION fail_bridge_line()`)
    }
    assert.equal((await freeze(db, registration.userId, 'bound-failed-write')).nominalMinor, 199n)
    await assert.rejects(db.transaction(tx => freezeSignupReferralConversion(tx, conversionDeps, { userId: referrer, capabilities: [] },
      { checkoutId: 'bound-failed-write', buyerUserId: registration.userId, programKey: 'friends' })), error => error.code === 'WELCOME_NOT_FOUND')
  }
  {
    const registration = await register(db, referrer)
    await db.transaction(tx => issueReferralWelcome(tx, grantDeps, { userId: registration.userId, capabilities: [] },
      { userId: registration.userId, policy: policy({ validForSeconds: 1 }) }))
    await delay(1100)
    await addPurchase(db, 'bound-expired-gift', registration.userId, seller, 'friends')
    const frozen = await freeze(db, registration.userId, 'bound-expired-gift')
    await setPaid(db, frozen.checkoutId, 'friends')
    assert.equal((await reconcile(db, frozen, registration.userId)).creditedMinor, 199n)
    assert.equal((await pool.query('SELECT count(*)::integer AS n FROM referrals WHERE referee_user_id=$1', [registration.userId])).rows[0].n, 1)
  }
  assert.equal(interleavings, 5)
  await delay(0)
  assert.deepEqual(warnings, [])
  console.log('SMOKE PASS: affiliate signup bridge public entrypoints, five observed PostgreSQL freeze/review/settlement/refund interleavings, cookie-independent proof, legacy isolation, exact original-credit reversal and rollback')
} finally {
  process.off('warning', onWarning); _resetVelocityMap(); resetAdaptersForTest(); resetFraudAdapterRegistrationForTest(); await harness.stop()
}
