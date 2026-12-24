import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { drizzle } from 'drizzle-orm/node-postgres'
import { withTransactionIdentity } from '@openprim/db'
import { connectInvoiceIssuer, getInvoiceIssuer, listInvoiceIssuers, setInvoiceIssuerActive,
  pushSchema, invoiceIssuersSchema } from '@openprim/invoicing/issuers'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'

const harness = await startNativeProofDatabase(invoiceIssuersSchema, pushSchema)
const { db, pool } = harness
const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
const key2 = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
const ring = { activeKeyId: 'v1', keys: { v1: key } }, owner = { ownerRef: 'seller-native' }
const input = (operationId = 'connect-one') => ({ operationId, provider: 'fixture',
  credentials: { apiUser: 'native-example-user', apiPass: 'native-example-test-value' }, currencies: ['USD'], languages: ['en'] })
let verificationCalls = 0, observed = 0
const provider = { provider: 'fixture', async verify(credentials) {
  assert.equal(credentials.apiUser, 'native-example-user')
  verificationCalls++
  return { credentialRef: 'checked-native-account' }
} }
async function waitBlocked(pids, blockerPid) {
  const deadline = performance.now() + 5000
  while (performance.now() < deadline) {
    const result = await pool.query(`WITH RECURSIVE waits(root,pid) AS (
      SELECT unnest($1::int[]),unnest($1::int[]) UNION SELECT root,unnest(pg_blocking_pids(pid)) FROM waits
    ) SELECT count(DISTINCT root)::integer AS count FROM waits WHERE pid=$2`, [pids, blockerPid])
    if (result.rows[0].count === pids.length) return
    await delay(10)
  }
  throw new Error('Expected real issuer metadata locks on separate PostgreSQL connections')
}
async function contend(lock, parameters, operations) {
  const clients = [], results = []
  let blocker, held = false
  try {
    blocker = await pool.connect(); clients.push(blocker)
    await blocker.query('BEGIN'); held = true
    await blocker.query(lock, parameters)
    const blockerPid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    const pids = []
    for (const operation of operations) {
      const client = await pool.connect(); clients.push(client)
      pids.push((await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid)
      const q = withTransactionIdentity(drizzle(client, { schema: invoiceIssuersSchema }))
      const originalTransaction = q.transaction.bind(q)
      let localTransactions = 0
      q.transaction = async (...args) => {
        localTransactions++
        try { return await originalTransaction(...args) } finally { localTransactions-- }
      }
      const verifier = { provider: 'fixture', async verify(credentials) {
        assert.equal(localTransactions, 0, 'Credential verification must be outside the connection transaction')
        return provider.verify(credentials)
      } }
      results.push(operation(q, verifier).then(value => ({ ok: true, value }), error => ({ ok: false, error })))
    }
    assert.equal(new Set([blockerPid, ...pids]).size, pids.length + 1)
    await waitBlocked(pids, blockerPid)
    await blocker.query('COMMIT'); held = false
    const settled = await Promise.all(results)
    observed++
    return settled
  } finally {
    if (held) await blocker.query('ROLLBACK')
    await Promise.allSettled(results)
    for (const client of clients) client.release()
  }
}
const insertLock = 'LOCK TABLE invoice_issuer_connection IN SHARE MODE'
try {
  const duplicate = await contend(insertLock, [], [
    (q, verifier) => connectInvoiceIssuer(q, owner, ring, verifier, input()),
    (q, verifier) => connectInvoiceIssuer(q, owner, ring, verifier, input()),
  ])
  assert.ok(duplicate.every(result => result.ok), duplicate.find(result => !result.ok)?.error)
  assert.deepEqual(duplicate[0].value, duplicate[1].value)
  const original = duplicate[0].value
  assert.equal(verificationCalls, 2)
  assert.equal((await pool.query('SELECT count(*)::integer AS n FROM invoice_issuer_connection')).rows[0].n, 1)

  const different = await contend(insertLock, [], [
    (q, verifier) => connectInvoiceIssuer(q, owner, ring, verifier, input('different')),
    (q, verifier) => connectInvoiceIssuer(q, owner, ring, verifier, { ...input('different'), credentials: { apiUser: 'native-example-user', apiPass: 'different-value' } }),
  ])
  assert.equal(different.filter(result => result.ok).length, 1)
  assert.equal(different.find(result => !result.ok).error.code, 'ISSUER_CONFLICT')

  const separate = await contend(insertLock, [], [
    (q, verifier) => connectInvoiceIssuer(q, { ownerRef: 'owner-a' }, ring, verifier, input('separate')),
    (q, verifier) => connectInvoiceIssuer(q, { ownerRef: 'owner-b' }, ring, verifier, input('separate')),
  ])
  assert.ok(separate.every(result => result.ok), separate.find(result => !result.ok)?.error)
  assert.notEqual(separate[0].value.id, separate[1].value.id)
  assert.equal(await getInvoiceIssuer(db, { ownerRef: 'owner-a' }, separate[1].value.id), null)

  const before = (await pool.query('SELECT * FROM invoice_issuer_connection WHERE id=$1', [original.id])).rows[0]
  const activation = await contend('SELECT id FROM invoice_issuer_connection WHERE id=$1 FOR UPDATE', [original.id], [
    q => q.transaction(tx => setInvoiceIssuerActive(tx, owner, original.id, false)),
    q => q.transaction(tx => setInvoiceIssuerActive(tx, owner, original.id, false)),
  ])
  assert.ok(activation.every(result => result.ok), activation.find(result => !result.ok)?.error)
  assert.deepEqual(activation[0].value, activation[1].value)
  const calls = verificationCalls
  assert.deepEqual(await connectInvoiceIssuer(db, owner, { activeKeyId: 'v2', keys: { v1: key, v2: key2 } }, provider, input()), activation[0].value)
  assert.equal(verificationCalls, calls)
  assert.equal((await pool.query('SELECT credential_envelope FROM invoice_issuer_connection WHERE id=$1', [original.id])).rows[0].credential_envelope, before.credential_envelope)
  assert.ok(!JSON.stringify(before).includes('native-example-test-value'))
  await assert.rejects(connectInvoiceIssuer(db, owner, { activeKeyId: 'v2', keys: { v2: key2 } }, provider, input()), error => error.code === 'ISSUER_KEY_UNAVAILABLE')

  const rowA = separate[0].value, rowB = separate[1].value
  const cipherA = (await pool.query('SELECT credential_envelope FROM invoice_issuer_connection WHERE id=$1', [rowA.id])).rows[0].credential_envelope
  await pool.query('UPDATE invoice_issuer_connection SET credential_envelope=$1 WHERE id=$2', [cipherA, rowB.id])
  await assert.rejects(connectInvoiceIssuer(db, { ownerRef: 'owner-b' }, ring, provider, input('separate')), error => error.code === 'ISSUER_INTEGRITY')
  await pushSchema(db)
  const page = await listInvoiceIssuers(db, owner, { limit: 1 })
  assert.ok(page.nextCursor)
  const next = await listInvoiceIssuers(db, owner, { limit: 1, cursor: page.nextCursor })
  assert.notEqual(page.items[0].id, next.items[0].id)
  assert.equal(next.nextCursor, null)
  assert.equal(observed, 4)
  console.log('SMOKE PASS: invoicing/issuers public exports, four observed PostgreSQL owner-operation/activation races, verification outside writes, original-key replay and bound ciphertext isolation')
} finally { await harness.stop() }
