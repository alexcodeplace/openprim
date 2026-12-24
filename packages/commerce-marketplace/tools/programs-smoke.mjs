import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { drizzle } from 'drizzle-orm/node-postgres'
import { sql } from 'drizzle-orm'
import { withTransactionIdentity } from '@openprim/db'
import { enrollAffiliate, getAffiliateEnrollment, setAffiliateEnrollmentStatus, createProgramLink,
  listProgramLinks, recordProgramClick, resolveProgramAttribution, pushProgramsSchema, programsDbSchema } from '@openprim/commerce-marketplace/programs'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'

const schema = programsDbSchema
const owner = { userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', capabilities: [] }
const stranger = { userId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', capabilities: [] }
const admin = { userId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', capabilities: ['orders.manage', 'vendors.manage', 'affiliate.manage'] }
const visitorRef = 'a_native_proof_visitor_reference_12345'
const harness = await startNativeProofDatabase(schema, async db => {
  await db.execute(sql`CREATE TABLE affiliate_enrollments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL UNIQUE, status text NOT NULL,
    commission_pct integer, enrolled_at timestamptz NOT NULL DEFAULT now(), suspended_at timestamptz,
    suspended_reason text, stripe_account_id text UNIQUE, stripe_status text NOT NULL DEFAULT 'none',
    stripe_payouts_enabled boolean NOT NULL DEFAULT false, stripe_updated_at timestamptz,
    tos_accepted_at timestamptz NOT NULL, tos_version text NOT NULL
  )`)
  await db.execute(sql`CREATE TABLE referral_links (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_user_id uuid NOT NULL, code text NOT NULL UNIQUE,
    kind text NOT NULL DEFAULT 'referral', commission_pct_override integer,
    commission_window_days_override integer, active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now()
  )`)
  await db.execute(sql`INSERT INTO referral_links(owner_user_id,code,kind) VALUES (${owner.userId},'LEGACY-CODE','referral')`)
  await pushProgramsSchema(db)
})
const { db, pool } = harness
const terms = version => ({ accepted: true, termsVersion: version })
const linkInput = operationId => ({ operationId, programKey: 'proof-program', kind: 'affiliate', targetPath: '/products/proof' })
const clickInput = (code, operationId = 'proof-click') => ({ code, visitorRef, operationId, windowSeconds: 3600,
  security: { ipHash: '0123456789abcdef', refererUrl: 'https://publisher.example/post', userAgent: 'BrowserFixture', country: 'US',
    secFetch: { secFetchMode: 'navigate', secFetchDest: 'document', secFetchSite: 'cross-site' },
    settings: { brandKeywordBlocklist: [], disallowedRefererHosts: [], allowedCountries: ['US'], couponDomains: [] } } })
const selection = receiptId => ({ receiptId, visitorRef, programKey: 'proof-program', model: 'last-click' })

async function waitBlocked(pids, blocker) {
  const deadline = performance.now() + 5000
  while (performance.now() < deadline) {
    const result = await pool.query(`WITH RECURSIVE waits(root,pid) AS (
      SELECT unnest($1::int[]), unnest($1::int[]) UNION SELECT root,unnest(pg_blocking_pids(pid)) FROM waits
    ) SELECT count(DISTINCT root)::int AS count FROM waits WHERE pid=$2`, [pids, blocker])
    if (result.rows[0].count === pids.length) return
    await delay(10)
  }
  throw new Error('Expected independently connected program operations to wait on their real source lock')
}
/** The held row belongs to this fixture; commands call only the public API on separate connections. */
async function contend(lock, parameters, operations, mutate) {
  const clients = [], outcomes = []
  let blocker, open = false
  try {
    blocker = await pool.connect(); clients.push(blocker)
    await blocker.query('BEGIN'); open = true
    await blocker.query(lock, parameters)
    if (mutate) await mutate(blocker)
    const blockerPid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    const pids = []
    for (const operation of operations) {
      const client = await pool.connect(); clients.push(client)
      pids.push((await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid)
      const database = withTransactionIdentity(drizzle(client, { schema }))
      outcomes.push(operation(database).then(value => ({ ok: true, value }), error => ({ ok: false, error })))
    }
    assert.equal(new Set([blockerPid, ...pids]).size, operations.length + 1)
    await waitBlocked(pids, blockerPid)
    await blocker.query('COMMIT'); open = false
    return await Promise.all(outcomes)
  } finally {
    if (open) await blocker.query('ROLLBACK')
    await Promise.allSettled(outcomes)
    for (const client of clients) client.release()
  }
}

try {
  const enrolled = await db.transaction(tx => enrollAffiliate(tx, owner, terms('v1')))
  assert.equal(enrolled.status, 'active')
  assert.equal(await getAffiliateEnrollment(db, stranger, owner.userId), null)
  const lockMembership = 'SELECT id FROM affiliate_enrollments WHERE user_id=$1 FOR UPDATE'
  {
    const results = await contend(lockMembership, [owner.userId], [
      q => q.transaction(tx => enrollAffiliate(tx, owner, terms('v2'))),
      q => q.transaction(tx => enrollAffiliate(tx, owner, terms('v2'))),
    ])
    assert.ok(results.every(result => result.ok))
    assert.deepEqual(results[0].value, results[1].value)
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM affiliate_enrollments')).rows[0].n, 1)
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM affiliate_program_terms')).rows[0].n, 2)
    assert.equal((await db.transaction(tx => enrollAffiliate(tx, owner, terms('v1')))).termsVersion, 'v2')
  }
  let link
  {
    const results = await contend(lockMembership, [owner.userId], [
      q => q.transaction(tx => createProgramLink(tx, owner, linkInput('create-one'))),
      q => q.transaction(tx => createProgramLink(tx, owner, linkInput('create-one'))),
    ])
    assert.ok(results.every(result => result.ok))
    assert.deepEqual(results[0].value, results[1].value)
    link = results[0].value
    assert.match(link.code, /^[A-F0-9]{32}$/)
    assert.equal((await listProgramLinks(db, owner, { ownerUserId: owner.userId, limit: 10 })).items.length, 1)
  }
  {
    const results = await contend(lockMembership, [owner.userId], [
      q => q.transaction(tx => createProgramLink(tx, owner, linkInput('conflicting'))),
      q => q.transaction(tx => createProgramLink(tx, owner, { ...linkInput('conflicting'), targetPath: '/different' })),
    ])
    assert.equal(results.filter(result => result.ok).length, 1)
    assert.equal(results.find(result => !result.ok).error.code, 'PROGRAM_CONFLICT')
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM referral_links WHERE operation_id=$1', ['conflicting'])).rows[0].n, 1)
  }
  let receipt
  {
    const input = clickInput(link.code)
    const results = await contend(lockMembership, [owner.userId], [
      q => q.transaction(tx => recordProgramClick(tx, input)), q => q.transaction(tx => recordProgramClick(tx, input)),
    ])
    assert.ok(results.every(result => result.ok && result.value.accepted))
    assert.deepEqual(results[0].value, results[1].value)
    receipt = results[0].value
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM affiliate_program_click')).rows[0].n, 1)
    assert.equal((await db.transaction(tx => resolveProgramAttribution(tx, selection(receipt.receiptId)))).beneficiaryUserId, owner.userId)
  }
  {
    const results = await contend(lockMembership, [owner.userId], [
      q => q.transaction(tx => resolveProgramAttribution(tx, selection(receipt.receiptId))),
    ], client => client.query("UPDATE affiliate_enrollments SET status='suspended',suspended_reason='proof-review' WHERE user_id=$1", [owner.userId]))
    assert.equal(results[0].ok, true)
    assert.equal(results[0].value, null)
    assert.equal((await db.transaction(tx => enrollAffiliate(tx, owner, terms('v2')))).status, 'suspended')
    await db.transaction(tx => setAffiliateEnrollmentStatus(tx, admin, { ownerUserId: owner.userId, status: 'active', reason: null }))
  }
  {
    const results = await contend('SELECT id FROM referral_links WHERE id=$1 FOR UPDATE', [link.id], [
      q => q.transaction(tx => resolveProgramAttribution(tx, selection(receipt.receiptId))),
    ], client => client.query('UPDATE referral_links SET active=false WHERE id=$1', [link.id]))
    assert.equal(results[0].ok, true)
    assert.equal(results[0].value, null)
  }
  await pushProgramsSchema(db)
  assert.equal((await pool.query("SELECT program_key FROM referral_links WHERE code='LEGACY-CODE'")).rows[0].program_key, null)
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM affiliate_program_click')).rows[0].n, 1)
  assert.ok(!JSON.stringify((await pool.query('SELECT * FROM affiliate_program_click')).rows).includes(visitorRef))
  console.log('SMOKE PASS: commerce-marketplace/programs public entrypoints, six observed PostgreSQL membership/link/receipt and revocation interleavings, durable consent and preserved legacy links')
} finally { await harness.stop() }
