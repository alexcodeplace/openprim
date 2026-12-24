import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { drizzle } from 'drizzle-orm/node-postgres'
import { sql } from 'drizzle-orm'
import { withTransactionIdentity } from '@openprim/db'
import { getOrderFinance } from '@openprim/commerce-orders/finance'
import { pushInvoiceIssuersSchema, setInvoiceIssuerActive } from '@openprim/invoicing/issuers'
import { pushInvoiceDocumentsSchema } from '@openprim/invoicing/documents'
import { connectMarketplaceInvoiceIssuer, selectSellerInvoiceIssuer, getSellerInvoiceSelections,
  prepareMarketplacePurchase, prepareMarketplaceSaleDocuments, prepareMarketplaceRefundDocuments,
  issueMarketplaceDocument, reconcileMarketplaceDocument, getMarketplaceDocument, listMarketplaceDocuments,
  pushMarketplaceDocumentsSchema, marketplaceDocumentsSchema } from '@openprim/commerce-marketplace/documents'
import { setup, listing, customer, pay, refund, composition, origin, attribution, admin } from './settlement-fixture.mjs'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'

const harness = await startNativeProofDatabase(marketplaceDocumentsSchema, async db => {
  await setup(db); await pushInvoiceIssuersSchema(db); await pushInvoiceDocumentsSchema(db); await pushMarketplaceDocumentsSchema(db)
  await db.execute(sql`CREATE TABLE invoice_fixture_party (user_id uuid PRIMARY KEY REFERENCES settlement_fixture_customer(id), name text NOT NULL, email text NOT NULL)`)
  await db.execute(sql`CREATE TABLE marketplace_provider_document (key text PRIMARY KEY, issuer text NOT NULL, kind text NOT NULL,
    currency text NOT NULL, amount bigint NOT NULL, document_id text NOT NULL, number text NOT NULL, url text NOT NULL)`)
})
const { db, pool } = harness
const scope = { marketplaceKey: 'independent-market' }
const ring = { activeKeyId: 'v1', keys: { v1: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))) } }
const verifier = { provider: 'fixture-docs', async verify() { return { credentialRef: 'native-verified-original' } } }
const input = operationId => ({ operationId, provider: 'fixture-docs', credentials: { owner: 'original-fixture', token: 'synthetic-test-only-key' }, currencies: ['EUR'], languages: ['de'] })
const policy = { ...scope, version: 'documents-v1', rules: [{ currency: 'EUR', language: 'de', mode: 'seller', documentType: 'invoice_receipt', platformIssuerId: null, externalPaymentMethod: 'credit_card' }] }
const deps = { purchase: composition(), policy, parties: { async readBuyerParty(tx, id) {
  const rows = await tx.execute(sql`SELECT name,email FROM invoice_fixture_party WHERE user_id=${id}::uuid`)
  return rows[0] ?? null
} } }
async function seller() {
  const value = await listing(db)
  const issuer = await connectMarketplaceInvoiceIssuer(db, scope, value.actor, 'seller', ring, verifier, input('connection'))
  return { ...value, issuer }
}
async function buyer() {
  const actor = await customer(db)
  await db.execute(sql`INSERT INTO invoice_fixture_party VALUES(${actor.userId}::uuid,'Original Native Buyer','native@example.test')`)
  return actor
}
const request = (items, operationId) => ({ operationId, market: 'market', lines: items.map(item => ({ variantId: item.variantId, quantity: 1 })),
  destinationCountry: 'DE', address: { ...origin, name: 'Native Buyer' }, deliveries: items.map(item => ({ vendorId: item.vendorId, serviceId: 'delivery' })), promotion: null, credit: null })
let observed = 0, submissions = 0, reads = 0
function track(client) {
  const q = withTransactionIdentity(drizzle(client, { schema: marketplaceDocumentsSchema }))
  const transaction = q.transaction.bind(q)
  let active = 0
  q.transaction = async (...args) => { active++; try { return await transaction(...args) } finally { active-- } }
  return { q, outside() { assert.equal(active, 0, 'No provider work inside a marketplace/source transaction') } }
}
function runtime(connection) {
  return { keyring: ring, provider: { name: 'fixture-docs', adapter: { async issue(credentials, spec) {
    connection.outside(); submissions++
    assert.deepEqual(credentials, { owner: 'original-fixture', token: 'synthetic-test-only-key' })
    assert.equal(spec.customer.name, 'Original Native Buyer')
    assert.equal(spec.currency, 'EUR'); assert.equal(spec.lang, 'de')
    const result = { documentId: crypto.randomUUID(), documentNumber: 'NATIVE-ORIGINAL', documentUrl: 'https://documents.example/native-original' }
    const total = spec.lineItems.reduce((sum, line) => sum + line.unitAmountMinor * BigInt(line.quantity), 0n)
    await pool.query('INSERT INTO marketplace_provider_document VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [spec.idempotencyKey, credentials.owner,
      spec.docType, spec.currency, total.toString(), result.documentId, result.documentNumber, result.documentUrl])
    return result
  } }, reader: { async read(credentials, request) {
    connection.outside(); reads++
    assert.equal(credentials.owner, 'original-fixture')
    const saved = (await pool.query('SELECT * FROM marketplace_provider_document WHERE key=$1 AND issuer=$2', [request.idempotencyKey, credentials.owner])).rows[0]
    return saved ? { status: 'found', idempotencyKey: saved.key, documentType: saved.kind, currency: saved.currency, totalMinor: BigInt(saved.amount),
      result: { documentId: saved.document_id, documentNumber: saved.number, documentUrl: saved.url } } : { status: 'unknown' }
  } } } }
}
async function blocked(pids, blocker) {
  const deadline = performance.now() + 5000
  while (performance.now() < deadline) {
    const result = await pool.query(`WITH RECURSIVE waits(root,pid) AS (
      SELECT unnest($1::int[]),unnest($1::int[]) UNION SELECT root,unnest(pg_blocking_pids(pid)) FROM waits
    ) SELECT count(DISTINCT root)::integer AS count FROM waits WHERE pid=$2`, [pids, blocker])
    if (result.rows[0].count === pids.length) return
    await delay(10)
  }
  throw new Error('Expected actual independent PostgreSQL source/vendor/document lock contention')
}
async function contend(lock, parameters, operations) {
  const clients = [], results = []
  let blocker, open = false
  try {
    blocker = await pool.connect(); clients.push(blocker)
    await blocker.query('BEGIN'); open = true; await blocker.query(lock, parameters)
    const pid = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0].pid, pids = []
    for (const operation of operations) {
      const client = await pool.connect(); clients.push(client)
      pids.push((await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid)
      const connection = track(client)
      results.push(operation(connection.q, runtime(connection)).then(value => ({ ok: true, value }), error => ({ ok: false, error })))
    }
    assert.equal(new Set([pid, ...pids]).size, operations.length + 1)
    await blocked(pids, pid)
    await blocker.query('COMMIT'); open = false
    const settled = await Promise.all(results); observed++; return settled
  } finally {
    if (open) await blocker.query('ROLLBACK')
    await Promise.allSettled(results)
    for (const client of clients) client.release()
  }
}
const customerLock = 'SELECT id FROM settlement_fixture_customer WHERE id=$1 FOR UPDATE'
try {
  const a = await seller(), b = await seller()
  const selected = await contend('SELECT id FROM vendor WHERE id=$1 FOR UPDATE', [a.vendorId], [
    q => q.transaction(tx => selectSellerInvoiceIssuer(tx, scope, a.actor, { operationId: 'select-one', issuerId: a.issuer.id, currency: 'EUR', language: 'de' })),
    q => q.transaction(tx => selectSellerInvoiceIssuer(tx, scope, a.actor, { operationId: 'select-one', issuerId: a.issuer.id, currency: 'EUR', language: 'de' })),
  ])
  assert.ok(selected.every(result => result.ok), selected.find(result => !result.ok)?.error)
  assert.deepEqual(selected[0].value, selected[1].value)
  await db.transaction(tx => selectSellerInvoiceIssuer(tx, scope, b.actor, { operationId: 'select-one', issuerId: b.issuer.id, currency: 'EUR', language: 'de' }))
  const actor = await buyer(), purchaseInput = request([a, b], 'same-purchase')
  const prepared = await contend(customerLock, [actor.userId], [
    q => q.transaction(tx => prepareMarketplacePurchase(tx, deps, actor, purchaseInput, attribution)),
    q => q.transaction(tx => prepareMarketplacePurchase(tx, deps, actor, purchaseInput, attribution)),
  ])
  assert.ok(prepared.every(result => result.ok), prepared.find(result => !result.ok)?.error)
  assert.deepEqual(prepared[0].value, prepared[1].value)
  const purchase = prepared[0].value
  assert.equal(purchase.totalMinor, 2618n)
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM purchase_invoice_plan WHERE purchase_id=$1', [purchase.id])).rows[0].n, 2)
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM stock_reservation')).rows[0].n, 2)
  await assert.rejects(db.transaction(tx => prepareMarketplaceSaleDocuments(tx, deps, purchase.id)), error => error.code === 'MARKETPLACE_DOCUMENT_NOT_PAID')

  const context = await pay(db, { config: deps.purchase, buyer: actor, purchase, listings: [a, b] })
  const sales = await contend(customerLock, [actor.userId], [
    q => q.transaction(tx => prepareMarketplaceSaleDocuments(tx, deps, purchase.id)),
    q => q.transaction(tx => prepareMarketplaceSaleDocuments(tx, deps, purchase.id)),
  ])
  assert.ok(sales.every(result => result.ok), sales.find(result => !result.ok)?.error)
  assert.deepEqual(sales[0].value, sales[1].value)
  const docs = sales[0].value.items, ownA = docs.find(item => item.vendorId === a.vendorId), ownB = docs.find(item => item.vendorId === b.vendorId)
  assert.equal(docs.reduce((sum, item) => sum + item.document.totalMinor, 0n), 2618n)
  assert.equal((await getOrderFinance(db, admin, purchase.orderId)).items.reduce((sum, item) => sum + item.vendorShareMinor, 0n), 1800n)
  assert.equal(await getMarketplaceDocument(db, scope, a.actor, ownB.id), null)
  assert.equal(await getMarketplaceDocument(db, { marketplaceKey: 'foreign' }, admin, ownA.id), null)
  const page = await listMarketplaceDocuments(db, scope, actor, { limit: 1 })
  assert.ok(page.nextCursor)
  assert.equal((await listMarketplaceDocuments(db, scope, actor, { limit: 1, cursor: page.nextCursor })).items.length, 1)
  assert.ok(!JSON.stringify(page, (_key, value) => typeof value === 'bigint' ? value.toString() : value).includes('native@example.test'))

  const issue = await contend('LOCK TABLE invoice_document IN SHARE MODE', [], [
    (q, rt) => issueMarketplaceDocument(q, deps, admin, rt, ownA.id),
    (q, rt) => issueMarketplaceDocument(q, deps, admin, rt, ownA.id),
  ])
  assert.ok(issue.every(result => result.ok), issue.find(result => !result.ok)?.error)
  assert.equal(submissions, 1)
  assert.equal((await getMarketplaceDocument(db, scope, actor, ownA.id)).document.state, 'issued')
  const connection = track(pool), rt = runtime(connection)
  await issueMarketplaceDocument(connection.q, deps, admin, rt, ownB.id)
  const returned = await refund(db, context, a.vendorId)
  const notes = await contend(customerLock, [actor.userId], [
    q => q.transaction(tx => prepareMarketplaceRefundDocuments(tx, deps, purchase.id, returned.id)),
    q => q.transaction(tx => prepareMarketplaceRefundDocuments(tx, deps, purchase.id, returned.id)),
  ])
  assert.ok(notes.every(result => result.ok), notes.find(result => !result.ok)?.error)
  assert.deepEqual(notes[0].value, notes[1].value)
  const note = notes[0].value.items[0]
  assert.equal(note.document.totalMinor, 1309n); assert.equal(note.document.originalDocumentId, ownA.id)
  await issueMarketplaceDocument(connection.q, deps, admin, rt, note.id)
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM invoice_prepared_document WHERE document_type='credit_note'")).rows[0].n, 1)

  const buyer2 = await buyer(), pendingPurchase = await db.transaction(tx => prepareMarketplacePurchase(tx, deps, buyer2, request([a], 'unknown-document'), attribution))
  await pay(db, { config: deps.purchase, buyer: buyer2, purchase: pendingPurchase, listings: [a] })
  const pending = (await db.transaction(tx => prepareMarketplaceSaleDocuments(tx, deps, pendingPurchase.id))).items[0]
  const originalIssue = rt.provider.adapter.issue
  rt.provider.adapter = { async issue(credentials, spec) { await originalIssue(credentials, spec); throw new Error('native provider response lost') } }
  assert.equal((await issueMarketplaceDocument(connection.q, deps, admin, rt, pending.id)).document.document.state, 'reconciliation_required')
  const previousCalls = submissions
  const replacement = await connectMarketplaceInvoiceIssuer(db, scope, a.actor, 'seller', ring, verifier, input('rotated'))
  await db.transaction(tx => selectSellerInvoiceIssuer(tx, scope, a.actor, { operationId: 'rotated', issuerId: replacement.id, currency: 'EUR', language: 'de' }))
  assert.equal((await getSellerInvoiceSelections(db, scope, a.actor))[0].issuerId, replacement.id)
  await db.transaction(tx => setInvoiceIssuerActive(tx, { ownerRef: a.issuer.ownerRef }, a.issuer.id, false))
  const recovered = await contend('SELECT idempotency_key FROM invoice_document WHERE idempotency_key=$1 FOR UPDATE', [`invoice-bound:v1:${pending.id}`], [
    (q, reader) => reconcileMarketplaceDocument(q, deps, admin, reader, pending.id),
    (q, reader) => reconcileMarketplaceDocument(q, deps, admin, reader, pending.id),
  ])
  assert.ok(recovered.every(result => result.ok), recovered.find(result => !result.ok)?.error)
  assert.deepEqual(recovered[0].value, recovered[1].value)
  assert.equal(recovered[0].value.document.state, 'issued')
  assert.equal(recovered[0].value.document.issuerId, a.issuer.id)
  assert.equal(submissions, previousCalls); assert.ok(reads > 0)
  await pushMarketplaceDocumentsSchema(db)
  assert.equal(observed, 6)
  console.log('SMOKE PASS: marketplace/documents public exports, six observed PostgreSQL issuer/source/refund/issue interleavings, exact buyer gross versus seller proceeds, original-party preservation and read-only original-provider recovery')
} finally { await harness.stop() }
