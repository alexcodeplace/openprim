import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { drizzle } from 'drizzle-orm/node-postgres'
import { eq, sql } from 'drizzle-orm'
import { withTransactionIdentity } from '@openprim/db'
import { ledgerAccounts, openAccount, creditAccount, getAccountBalance, reverseAccountCredit, setAccountStatus, pushAccountsSchema } from '@openprim/ledger/accounts'
import { reviewedPayoutsDbSchema, migrateReviewedPayoutFunding, requestReviewedPayout, requestReviewedPayoutInTransaction, cancelReviewedPayoutInTransaction, getReviewedPayout, sendReviewedPayout, cancelReviewedPayout, reconcileReviewedPayout } from '@openprim/affiliate/payouts'
import { PayoutError } from '@openprim/billing/payouts'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'

const schema = reviewedPayoutsDbSchema
const past = new Date('2020-01-01T00:00:00.000Z')
const approval = { kind: 'manual', actorId: 'proof-operator' }
const target = account => ({ accountId: account.id, ownerRef: account.ownerRef })
const funding = account => ({ kind: 'account', ...target(account) })
const requestFor = (account, amountMinor = 5000n) => ({ payoutId: crypto.randomUUID(), funding: funding(account),
  amountMinor, currency: account.currency, minimumMinor: 100n, provider: 'proof-rail', recipient: { kind: 'account', id: 'proof_destination' } })

// Original payout schema is intentional: the public migration must preserve and extend it.
const harness = await startNativeProofDatabase(schema, async db => {
  await pushAccountsSchema(db)
  await db.execute(sql`CREATE TABLE affiliate_enrollments (id uuid PRIMARY KEY, user_id uuid NOT NULL UNIQUE, status text NOT NULL)`)
  await db.execute(sql`CREATE TABLE affiliate_entries (entry_id uuid PRIMARY KEY REFERENCES ledger_entries(id))`)
  await db.execute(sql`CREATE TABLE affiliate_payouts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL,
    enrollment_id uuid NOT NULL REFERENCES affiliate_enrollments(id), amount_agorot bigint NOT NULL,
    status text NOT NULL, requested_at timestamptz NOT NULL DEFAULT now(), approved_at timestamptz,
    approved_by_user_id uuid, processing_at timestamptz, paid_at timestamptz, failed_at timestamptz,
    failure_reason text, stripe_transfer_id text UNIQUE, stripe_payout_id text UNIQUE,
    idempotency_key text NOT NULL UNIQUE, ledger_entry_id uuid UNIQUE REFERENCES affiliate_entries(entry_id)
  )`)
  await db.execute(sql`CREATE UNIQUE INDEX affiliate_payouts_one_active_idx ON affiliate_payouts(user_id) WHERE status IN ('requested','approved','processing')`)
  await db.execute(sql`CREATE TABLE affiliate_payout_transfers (
    payout_id uuid PRIMARY KEY REFERENCES affiliate_payouts(id), provider text NOT NULL, currency text NOT NULL,
    recipient_kind text NOT NULL CHECK (recipient_kind IN ('email','account')), recipient_id text NOT NULL,
    state text NOT NULL DEFAULT 'ready' CHECK (state IN ('ready','submitting','submitted','pending','unknown','paid','failed','cancelled')),
    provider_ref text, approval_mode text, approved_by text, approved_at timestamptz, attempted_at timestamptz,
    checked_at timestamptz, error_code text, UNIQUE(provider,provider_ref),
    CHECK (approval_mode IS NULL OR approval_mode = 'automatic' OR (approval_mode = 'manual' AND approved_by IS NOT NULL))
  )`)
  await migrateReviewedPayoutFunding(db)
  await db.execute(sql`CREATE TABLE payout_proof_source (account_id uuid PRIMARY KEY REFERENCES ledger_account(id), refunded_minor bigint NOT NULL CHECK(refunded_minor >= 0), applied_minor bigint NOT NULL CHECK(applied_minor >= 0 AND applied_minor <= refunded_minor))`)
})
const { db, pool } = harness

async function seed() {
  const account = await db.transaction(tx => openAccount(tx, { ownerRef: `seller:${crypto.randomUUID()}`, purpose: 'proceeds', currency: 'USD', kind: 'cash' }))
  const credit = await db.transaction(tx => creditAccount(tx, { ...target(account), operationId: 'first-order',
    sourceType: 'order', sourceId: 'original-order', amountMinor: 10_000n, currency: account.currency, matureAt: past, withdrawableAt: past }))
  return { account, credit }
}
function providerFor(request) {
  let submissions = 0, reads = 0
  const provider = {
    provider: 'proof-rail',
    async submitPayout(tuple) {
      submissions++
      assert.deepEqual(tuple, { payoutId: request.payoutId, amountMinor: request.amountMinor, currency: request.currency, recipient: request.recipient })
      const observed = (await pool.query('SELECT state FROM affiliate_payout_transfers WHERE payout_id=$1', [request.payoutId])).rows[0]
      assert.equal(observed.state, 'submitting', 'Claim must be committed before provider I/O')
      return { status: 'paid', providerRef: `transfer_${request.payoutId}` }
    },
    async readPayout(tuple, ref) {
      reads++
      assert.equal(tuple.payoutId, request.payoutId)
      return { status: 'paid', providerRef: ref }
    },
  }
  return { provider, counts: () => ({ submissions, reads }) }
}
async function payoutRow(id) { return (await pool.query('SELECT p.*,t.state FROM affiliate_payouts p JOIN affiliate_payout_transfers t ON t.payout_id=p.id WHERE p.id=$1', [id])).rows[0] }
async function accountBalance(account) { return getAccountBalance(db, target(account)) }

/** Wait on actual PostgreSQL lock relationships, including a queued waiter's transitive blocker. */
async function waitForBlockers(pids, blockerPid) {
  const deadline = performance.now() + 5000
  while (performance.now() < deadline) {
    const blocked = await Promise.all(pids.map(async pid => {
      const result = await pool.query(`WITH RECURSIVE waits(pid) AS (
        SELECT $1::integer UNION SELECT unnest(pg_blocking_pids(pid)) FROM waits
      ) SELECT EXISTS(SELECT 1 FROM waits WHERE pid=$2::integer) AS blocked`, [pid, blockerPid])
      return result.rows[0].blocked
    }))
    if (blocked.every(Boolean)) return
    await delay(10)
  }
  throw new Error('Expected independently connected payout operations to block on the held source row')
}

/** Queue real exported lifecycle calls on separate connections, then release the exact source lock. */
async function contend(account, operations) {
  const clients = [], pending = []
  let blocker, transactionOpen = false
  try {
    blocker = await pool.connect(); clients.push(blocker)
    await blocker.query('BEGIN'); transactionOpen = true
    await blocker.query('SELECT id FROM ledger_account WHERE id=$1 FOR UPDATE', [account.id])
    const blockerPid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    const pids = []
    for (const operation of operations) {
      const client = await pool.connect(); clients.push(client)
      pids.push((await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid)
      const connectedDb = withTransactionIdentity(drizzle(client, { schema }))
      pending.push(operation(connectedDb).then(value => ({ ok: true, value }), error => ({ ok: false, error })))
    }
    assert.equal(new Set([blockerPid, ...pids]).size, operations.length + 1)
    await waitForBlockers(pids, blockerPid)
    await blocker.query('COMMIT'); transactionOpen = false
    return await Promise.all(pending)
  } finally {
    if (transactionOpen) await blocker.query('ROLLBACK')
    await Promise.allSettled(pending)
    for (const client of clients) client.release()
  }
}

/** Commit a real refund/freeze before an already-waiting approval, without wrapping provider I/O in a tx. */
async function effectBeforeApproval(effect, approve) {
  const clients = []
  let release
  const released = new Promise(resolve => { release = resolve })
  let announce
  const ready = new Promise(resolve => { announce = resolve })
  let first, second
  try {
    const a = await pool.connect(); clients.push(a)
    const b = await pool.connect(); clients.push(b)
    const firstPid = (await a.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    const secondPid = (await b.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    const sourceDb = withTransactionIdentity(drizzle(a, { schema }))
    const payoutDb = withTransactionIdentity(drizzle(b, { schema }))
    first = sourceDb.transaction(async tx => { const value = await effect(tx); announce(); await released; return value })
    await Promise.race([ready, first.then(() => { throw new Error('Source transaction returned before announcing readiness') })])
    second = approve(payoutDb).then(value => ({ ok: true, value }), error => ({ ok: false, error }))
    await waitForBlockers([secondPid], firstPid)
    release()
    await first
    return await second
  } finally {
    release()
    await Promise.allSettled([...(first ? [first] : []), ...(second ? [second] : [])])
    for (const client of clients) client.release()
  }
}

try {
  {
    const { account } = await seed(), request = requestFor(account)
    const results = await contend(account, [q => requestReviewedPayout(q, request), q => requestReviewedPayout(q, request)])
    assert.equal(results.every(result => result.ok), true)
    assert.equal(results[0].value.payoutId, results[1].value.payoutId)
    assert.equal((await accountBalance(account)).maturedMinor, 5000n)
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM ledger_account_reservation WHERE account_id=$1', [account.id])).rows[0].n, 1)
  }
  {
    const { account } = await seed()
    const results = await contend(account, [q => requestReviewedPayout(q, requestFor(account)), q => requestReviewedPayout(q, requestFor(account))])
    assert.equal(results.filter(result => result.ok).length, 1)
    assert.equal(results.find(result => !result.ok).error.code, 'PAYOUT_INVALID_STATE')
    assert.equal((await accountBalance(account)).maturedMinor, 5000n)
  }
  {
    const { account } = await seed(), request = requestFor(account), rail = providerFor(request)
    await requestReviewedPayout(db, request)
    const results = await contend(account, [q => sendReviewedPayout(q, rail.provider, { payoutId: request.payoutId, approval }), q => sendReviewedPayout(q, rail.provider, { payoutId: request.payoutId, approval })])
    assert.equal(results.every(result => result.ok), true)
    assert.deepEqual(rail.counts(), { submissions: 1, reads: 0 })
    assert.equal((await payoutRow(request.payoutId)).state, 'paid')
    assert.equal((await accountBalance(account)).maturedMinor, 5000n)
  }
  {
    const { account } = await seed(), request = requestFor(account), rail = providerFor(request)
    await requestReviewedPayout(db, request)
    const results = await contend(account, [q => cancelReviewedPayout(q, { payoutId: request.payoutId, funding: funding(account) }), q => sendReviewedPayout(q, rail.provider, { payoutId: request.payoutId, approval })])
    const final = await payoutRow(request.payoutId)
    if (final.state === 'cancelled') {
      assert.equal(results.every(result => result.ok), true)
      assert.equal(rail.counts().submissions, 0)
      assert.equal((await accountBalance(account)).maturedMinor, 10_000n)
    } else {
      assert.equal(final.state, 'paid')
      assert.equal(results[0].ok, false)
      assert.equal(results[0].error.code, 'PAYOUT_ALREADY_SENT')
      assert.equal(rail.counts().submissions, 1)
      assert.equal((await accountBalance(account)).maturedMinor, 5000n)
    }
  }
  {
    const { account, credit } = await seed(), request = requestFor(account, 10_000n), rail = providerFor(request)
    await requestReviewedPayout(db, request)
    await db.transaction(tx => creditAccount(tx, { ...target(account), operationId: 'not-authorized', sourceType: 'order', sourceId: 'second-order', amountMinor: 5000n, currency: 'USD', matureAt: past, withdrawableAt: null }))
    const result = await effectBeforeApproval(tx => reverseAccountCredit(tx, { ...target(account), creditId: credit.id, operationId: 'before-approval', amountMinor: 5000n, currency: 'USD' }), q => sendReviewedPayout(q, rail.provider, { payoutId: request.payoutId, approval }))
    assert.equal(result.ok, false)
    assert.equal(result.error.code, 'ACCOUNT_FUNDS_CHANGED')
    assert.equal((await accountBalance(account)).carriedDebtMinor, 0n)
    assert.equal(rail.counts().submissions, 0)
  }
  {
    const { account } = await seed(), request = requestFor(account), rail = providerFor(request)
    await requestReviewedPayout(db, request)
    const result = await effectBeforeApproval(tx => setAccountStatus(tx, target(account), 'frozen'), q => sendReviewedPayout(q, rail.provider, { payoutId: request.payoutId, approval }))
    assert.equal(result.ok, false)
    assert.equal(result.error.code, 'ACCOUNT_FROZEN')
    assert.equal(rail.counts().submissions, 0)
    await cancelReviewedPayout(db, { payoutId: request.payoutId, funding: funding(account) })
    assert.equal((await accountBalance(account)).maturedMinor, 10_000n)
  }
  {
    const { account, credit } = await seed(), request = requestFor(account), rail = providerFor(request)
    await requestReviewedPayout(db, request)
    const originalSubmit = rail.provider.submitPayout
    rail.provider.submitPayout = async tuple => {
      await originalSubmit(tuple)
      await db.transaction(tx => setAccountStatus(tx, target(account), 'frozen'))
      await db.transaction(tx => reverseAccountCredit(tx, { ...target(account), creditId: credit.id, operationId: 'in-flight-refund', amountMinor: 10_000n, currency: 'USD' }))
      return { status: 'unknown', code: 'RESPONSE_LOST' }
    }
    assert.equal((await sendReviewedPayout(db, rail.provider, { payoutId: request.payoutId, approval })).state, 'unknown')
    assert.equal((await accountBalance(account)).carriedDebtMinor, 5000n)
    const paid = await reconcileReviewedPayout(db, rail.provider, { payoutId: request.payoutId, providerRef: `transfer_${request.payoutId}` })
    assert.equal(paid.state, 'paid')
    assert.deepEqual(rail.counts(), { submissions: 1, reads: 1 })
    assert.equal((await accountBalance(account)).maturedMinor, 0n)
    assert.equal((await accountBalance(account)).carriedDebtMinor, 5000n)
  }
  {
    const { account } = await seed(), request = requestFor(account), rail = providerFor(request)
    await requestReviewedPayout(db, request)
    const originalSubmit = rail.provider.submitPayout
    rail.provider.submitPayout = async tuple => { await originalSubmit(tuple); return { status: 'pending', providerRef: `transfer_${request.payoutId}` } }
    await sendReviewedPayout(db, rail.provider, { payoutId: request.payoutId, approval })
    const pending = Promise.withResolvers()
    const started = Promise.withResolvers()
    const originalRead = rail.provider.readPayout
    let reads = 0
    rail.provider.readPayout = async (tuple, ref) => {
      const actual = await originalRead(tuple, ref)
      if (++reads === 1) { started.resolve(); return pending.promise }
      return actual
    }
    const slow = reconcileReviewedPayout(db, rail.provider, { payoutId: request.payoutId })
    try {
      await Promise.race([started.promise, slow.then(() => { throw new Error('Reconciliation completed before its controlled read') })])
      assert.equal((await reconcileReviewedPayout(db, rail.provider, { payoutId: request.payoutId })).state, 'paid')
    } finally {
      pending.resolve({ status: 'pending', providerRef: `transfer_${request.payoutId}` })
      await slow
    }
    assert.equal((await slow).state, 'paid')
    assert.equal((await payoutRow(request.payoutId)).state, 'paid')
    const linked = (await pool.query('SELECT r.state, r.restored_minor FROM ledger_account_reservation r JOIN affiliate_payouts p ON p.ledger_entry_id=r.id WHERE p.id=$1', [request.payoutId])).rows[0]
    assert.equal(linked.state, 'consumed')
    assert.equal(BigInt(linked.restored_minor), 0n)
    assert.deepEqual(rail.counts(), { submissions: 1, reads: 2 })
    assert.equal((await accountBalance(account)).maturedMinor, 5000n)
  }
  {
    const { account } = await seed(), request = requestFor(account)
    await assert.rejects(db.transaction(async tx => {
      await requestReviewedPayoutInTransaction(tx, request)
      throw new Error('test-owned linkage failure')
    }), /test-owned linkage failure/)
    assert.equal((await accountBalance(account)).maturedMinor, 10000n)
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM affiliate_payouts WHERE id=$1', [request.payoutId])).rows[0].n, 0)
    const pending = await db.transaction(tx => requestReviewedPayoutInTransaction(tx, request))
    assert.deepEqual(await getReviewedPayout(db, funding(account), request.payoutId), pending)
    await assert.rejects(db.transaction(async tx => {
      await cancelReviewedPayoutInTransaction(tx, { payoutId: request.payoutId, funding: funding(account) })
      throw new Error('test-owned cancellation failure')
    }), /test-owned cancellation failure/)
    assert.equal((await getReviewedPayout(db, funding(account), request.payoutId)).state, 'ready')
    assert.equal((await accountBalance(account)).maturedMinor, 5000n)
    await db.transaction(tx => cancelReviewedPayoutInTransaction(tx, { payoutId: request.payoutId, funding: funding(account) }))
    assert.equal((await accountBalance(account)).maturedMinor, 10000n)
  }
  {
    const { account, credit } = await seed(), request = requestFor(account), rail = providerFor(request)
    await requestReviewedPayout(db, request)
    await db.execute(sql`INSERT INTO payout_proof_source(account_id,refunded_minor,applied_minor) VALUES (${account.id}::uuid,0,0)`)
    let checks = 0
    const preflight = { async check(tx, payout) {
      checks++
      assert.deepEqual(payout.funding, funding(account))
      const rows = await tx.execute(sql`SELECT refunded_minor,applied_minor FROM payout_proof_source WHERE account_id=${account.id}::uuid`)
      assert.equal(rows.length, 1)
      if (BigInt(rows[0].refunded_minor) !== BigInt(rows[0].applied_minor)) throw new PayoutError('PAYOUT_FUNDS_CHANGED')
    } }
    const rejected = await effectBeforeApproval(async tx => {
      await tx.select().from(ledgerAccounts).where(eq(ledgerAccounts.id, account.id)).for('update')
      await tx.execute(sql`UPDATE payout_proof_source SET refunded_minor=2000 WHERE account_id=${account.id}::uuid`)
    }, q => sendReviewedPayout(q, rail.provider, { payoutId: request.payoutId, approval }, preflight))
    assert.equal(rejected.ok, false)
    assert.equal(rejected.error.code, 'PAYOUT_FUNDS_CHANGED')
    assert.equal(rail.counts().submissions, 0)
    assert.equal((await payoutRow(request.payoutId)).state, 'ready')
    assert.equal((await accountBalance(account)).maturedMinor, 5000n)
    await db.transaction(async tx => {
      await reverseAccountCredit(tx, { ...target(account), creditId: credit.id, operationId: 'apply-source-refund', amountMinor: 2000n, currency: 'USD' })
      await tx.execute(sql`UPDATE payout_proof_source SET applied_minor=2000 WHERE account_id=${account.id}::uuid`)
    })
    assert.equal((await sendReviewedPayout(db, rail.provider, { payoutId: request.payoutId, approval }, preflight)).state, 'paid')
    await sendReviewedPayout(db, rail.provider, { payoutId: request.payoutId, approval }, preflight)
    assert.equal(checks, 2)
    assert.equal(rail.counts().submissions, 1)
    assert.equal((await accountBalance(account)).maturedMinor, 3000n)
  }
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM affiliate_enrollments')).rows[0].n, 0)
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM affiliate_entries')).rows[0].n, 0)
  console.log('SMOKE PASS: affiliate/payouts account-funded lifecycle, seven observed PostgreSQL source-lock interleavings, atomic consumer linkage, source-refund preflight, late committed outcome and zero fictitious affiliate enrollments')
} finally { await harness.stop() }
