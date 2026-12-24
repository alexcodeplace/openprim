import { verifyOriginalMorningDocumentRecovery } from './morning-read-smoke.mjs'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { drizzle } from 'drizzle-orm/node-postgres'
import { sql } from 'drizzle-orm'
import { withTransactionIdentity } from '@openprim/db'
import { issueInvoice } from '@openprim/invoicing'
import { connectInvoiceIssuer, setInvoiceIssuerActive, pushSchema } from '@openprim/invoicing/issuers'
import { prepareInvoiceDocument, getInvoiceDocument, listInvoiceDocuments, issuePreparedInvoiceDocument,
  reconcilePreparedInvoiceDocument, pushSchema as pushDocuments, invoiceDocumentsSchema } from '@openprim/invoicing/documents'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'

const harness = await startNativeProofDatabase(invoiceDocumentsSchema, async db => {
  await pushSchema(db)
  // An actual populated old issuance table, before claim/read-recovery metadata was added.
  await db.execute(sql`CREATE TABLE invoice_document (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), idempotency_key text NOT NULL UNIQUE,
    document_id text NOT NULL, document_number text NOT NULL, document_url text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`)
  await db.execute(sql`INSERT INTO invoice_document(idempotency_key,document_id,document_number,document_url)
    VALUES('legacy-document','legacy-id','LEGACY-1','https://documents.example/legacy')`)
  await pushDocuments(db)
  await db.execute(sql`CREATE TABLE document_provider_receipt (request_key text PRIMARY KEY, document_type text NOT NULL,
    currency text NOT NULL, total_minor bigint NOT NULL, document_id text NOT NULL, document_number text NOT NULL, document_url text NOT NULL)`)
})
const { db, pool } = harness
const owner = { ownerRef: 'independent-document-owner' }, foreign = { ownerRef: 'foreign-owner' }
const keyring = { activeKeyId: 'original', keys: { original: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))) } }
const issuer = await connectInvoiceIssuer(db, owner, keyring, { provider: 'fixture', async verify() { return { credentialRef: 'actual-fixture-account' } } }, {
  operationId: 'verified-one', provider: 'fixture', credentials: { account: 'fixture-account', secret: 'fixture-only-secret' }, currencies: ['EUR'], languages: ['de'],
})
const input = (sourceId, amount = 2200n, originalDocumentId = null) => ({ issuerId: issuer.id, sourceType: originalDocumentId === null ? 'settled-sale' : 'verified-refund',
  sourceId, originalDocumentId, expectedTotalMinor: amount,
  document: { docType: originalDocumentId === null ? 'invoice_receipt' : 'credit_note', currency: 'EUR', lang: 'de',
    customer: { name: 'Independent Buyer', email: 'buyer@example.test' },
    lineItems: [{ description: 'Actual original merchandise', qty: 1, unitAmountMinor: amount, taxTreatment: 'inclusive', vatRateBasisPoints: 1000 }],
    payments: originalDocumentId === null ? [{ method: 'bank_transfer', amountMinor: amount, currency: 'EUR', date: '2026-09-24', reference: 'verified-bank-receipt' }] : [] },
})
let observed = 0, submissions = 0, lookups = 0
function tracked(raw) {
  const q = withTransactionIdentity(drizzle(raw, { schema: invoiceDocumentsSchema }))
  const transaction = q.transaction.bind(q)
  let active = 0
  q.transaction = async (...args) => { active++; try { return await transaction(...args) } finally { active-- } }
  return { q, assertOutside() { assert.equal(active, 0, 'No document-provider I/O inside a local SQL transaction') } }
}
function runtime(connection) {
  return { keyring, provider: { name: 'fixture', adapter: { async issue(credentials, spec) {
    connection.assertOutside()
    assert.deepEqual(credentials, { account: 'fixture-account', secret: 'fixture-only-secret' })
    submissions++
    const result = { documentId: `native-${crypto.randomUUID()}`, documentNumber: 'NATIVE-1', documentUrl: 'https://documents.example/original' }
    await pool.query('INSERT INTO document_provider_receipt VALUES($1,$2,$3,$4,$5,$6,$7)', [spec.idempotencyKey, spec.docType, spec.currency,
      spec.lineItems.reduce((sum, line) => sum + line.unitAmountMinor * BigInt(line.qty), 0n).toString(), result.documentId, result.documentNumber, result.documentUrl])
    return result
  } }, reader: { async read(credentials, request) {
    connection.assertOutside(); lookups++
    assert.deepEqual(credentials, { account: 'fixture-account', secret: 'fixture-only-secret' })
    const row = (await pool.query('SELECT * FROM document_provider_receipt WHERE request_key=$1', [request.idempotencyKey])).rows[0]
    return row ? { status: 'found', idempotencyKey: row.request_key, documentType: row.document_type, currency: row.currency, totalMinor: BigInt(row.total_minor),
      result: { documentId: row.document_id, documentNumber: row.document_number, documentUrl: row.document_url } } : { status: 'unknown' }
  } } } }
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
  throw new Error('Expected separate PostgreSQL issuer/source/claim lock waits')
}
async function contend(lock, values, operations) {
  const clients = [], results = []
  let blocker, opened = false
  try {
    blocker = await pool.connect(); clients.push(blocker)
    await blocker.query('BEGIN'); opened = true
    await blocker.query(lock, values)
    const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid, pids = []
    for (const operation of operations) {
      const client = await pool.connect(); clients.push(client)
      pids.push((await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid)
      const connection = tracked(client)
      results.push(operation(connection.q, runtime(connection)).then(value => ({ ok: true, value }), error => ({ ok: false, error })))
    }
    assert.equal(new Set([pid, ...pids]).size, operations.length + 1)
    await waitBlocked(pids, pid)
    await blocker.query('COMMIT'); opened = false
    const settled = await Promise.all(results); observed++; return settled
  } finally {
    if (opened) await blocker.query('ROLLBACK')
    await Promise.allSettled(results)
    for (const client of clients) client.release()
  }
}
try {
  const originalLegacy = (await pool.query("SELECT * FROM invoice_document WHERE idempotency_key='legacy-document'")).rows[0]
  const pair = await contend('SELECT id FROM invoice_issuer_connection WHERE id=$1 FOR UPDATE', [issuer.id], [
    q => q.transaction(tx => prepareInvoiceDocument(tx, owner, input('sale-one'))),
    q => q.transaction(tx => prepareInvoiceDocument(tx, owner, input('sale-one'))),
  ])
  assert.ok(pair.every(x => x.ok), pair.find(x => !x.ok)?.error); assert.deepEqual(pair[0].value, pair[1].value)
  const prepared = pair[0].value
  assert.equal(await getInvoiceDocument(db, foreign, prepared.id), null)
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM invoice_prepared_document')).rows[0].n, 1)

  const different = await contend('SELECT id FROM invoice_issuer_connection WHERE id=$1 FOR UPDATE', [issuer.id], [
    q => q.transaction(tx => prepareInvoiceDocument(tx, owner, input('changed-source'))),
    q => q.transaction(tx => prepareInvoiceDocument(tx, owner, input('changed-source', 3300n))),
  ])
  assert.equal(different.filter(x => x.ok).length, 1)
  assert.equal(different.find(x => !x.ok).error.code, 'INVOICE_DOCUMENT_CONFLICT')

  const issues = await contend('LOCK TABLE invoice_document IN SHARE MODE', [], [
    (q, rt) => issuePreparedInvoiceDocument(q, owner, rt, prepared.id),
    (q, rt) => issuePreparedInvoiceDocument(q, owner, rt, prepared.id),
  ])
  assert.ok(issues.every(x => x.ok), issues.find(x => !x.ok)?.error)
  assert.equal(submissions, 1)
  const issued = await getInvoiceDocument(db, owner, prepared.id)
  assert.equal(issued.state, 'issued')
  const notes = await contend('SELECT id FROM invoice_prepared_document WHERE id=$1 FOR UPDATE', [prepared.id], [
    q => q.transaction(tx => prepareInvoiceDocument(tx, owner, input('refund-a', 1500n, prepared.id))),
    q => q.transaction(tx => prepareInvoiceDocument(tx, owner, input('refund-b', 1500n, prepared.id))),
  ])
  assert.equal(notes.filter(x => x.ok).length, 1)
  assert.equal(notes.find(x => !x.ok).error.code, 'INVOICE_DOCUMENT_EXCEEDS_ORIGINAL')

  const connection = tracked(pool), rt = runtime(connection)
  const uncertain = await db.transaction(tx => prepareInvoiceDocument(tx, owner, input('uncertain-source')))
  const actualIssue = rt.provider.adapter.issue
  rt.provider.adapter = { async issue(credentials, spec) {
    await actualIssue(credentials, spec)
    throw new Error('provider-response-lost-fixture')
  } }
  const unknown = await issuePreparedInvoiceDocument(connection.q, owner, rt, uncertain.id)
  assert.equal(unknown.document.state, 'reconciliation_required')
  const submitted = submissions
  await db.transaction(tx => setInvoiceIssuerActive(tx, owner, issuer.id, false))
  const recovered = await contend('SELECT idempotency_key FROM invoice_document WHERE idempotency_key=$1 FOR UPDATE', [`invoice-bound:v1:${uncertain.id}`], [
    (q, readRuntime) => reconcilePreparedInvoiceDocument(q, owner, readRuntime, uncertain.id),
    (q, readRuntime) => reconcilePreparedInvoiceDocument(q, owner, readRuntime, uncertain.id),
  ])
  assert.ok(recovered.every(x => x.ok), recovered.find(x => !x.ok)?.error)
  assert.deepEqual(recovered[0].value, recovered[1].value)
  assert.equal(recovered[0].value.state, 'issued'); assert.equal(submissions, submitted)
  assert.equal((await issuePreparedInvoiceDocument(connection.q, owner, rt, uncertain.id)).document.state, 'issued')
  assert.equal(submissions, submitted)
  await db.transaction(tx => setInvoiceIssuerActive(tx, owner, issuer.id, true))

  // The real provider has stored its receipt while the original response remains in flight.
  const late = await db.transaction(tx => prepareInvoiceDocument(tx, owner, input('late-response')))
  let started, release
  const entered = new Promise(resolve => { started = resolve })
  const delayed = new Promise(resolve => { release = resolve })
  const lateRuntime = runtime(connection)
  const providerIssue = lateRuntime.provider.adapter.issue
  lateRuntime.provider.adapter = { async issue(credentials, spec) {
    const result = await providerIssue(credentials, spec)
    started(result); await delayed
    return { ...result, documentId: 'late-conflicting-id' }
  } }
  const original = issuePreparedInvoiceDocument(connection.q, owner, lateRuntime, late.id)
  const actualResult = await entered
  try {
    const saved = await reconcilePreparedInvoiceDocument(connection.q, owner, lateRuntime, late.id)
    assert.deepEqual(saved.result, actualResult)
  } finally { release() }
  await original
  assert.deepEqual((await getInvoiceDocument(db, owner, late.id)).result, actualResult)
  assert.equal((await issuePreparedInvoiceDocument(connection.q, owner, lateRuntime, late.id)).document.state, 'issued')

  const currentCalls = submissions
  const legacySpec = { customer: { name: 'Old Buyer' }, docType: 'invoice', currency: 'EUR', idempotencyKey: 'legacy-document',
    lineItems: [{ description: 'Old item', qty: 1, unitAmountMinor: 1n, taxTreatment: 'exempt', vatRateBasisPoints: 0 }] }
  const legacy = await issueInvoice(db, { async issue() { throw new Error('Must not issue original historical receipt again') } }, {}, legacySpec)
  assert.equal(legacy.ok, true); assert.equal(legacy.result.documentId, 'legacy-id')
  await pushDocuments(db)
  assert.equal((await pool.query("SELECT id FROM invoice_document WHERE idempotency_key='legacy-document'")).rows[0].id, originalLegacy.id)
  assert.equal(submissions, currentCalls); assert.ok(lookups >= 3)
  const page = await listInvoiceDocuments(db, owner, { limit: 1 })
  assert.equal(page.items.length, 1); assert.ok(page.nextCursor)
  assert.equal(observed, 5)
  await verifyOriginalMorningDocumentRecovery(db)
  console.log('SMOKE PASS: invoicing/documents public exports, five observed PostgreSQL source/issuer/principal/claim races, provider calls outside transactions, original-version read-only recovery and late-response preservation')
} finally { await harness.stop() }
