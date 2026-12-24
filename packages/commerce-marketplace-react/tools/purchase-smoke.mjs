import { normalizeRelativeUrl, isRelativeUrlError } from '@openprim/util/relative-url'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { PurchaseProvider, usePurchase, revivePurchaseResponse, isPurchaseBindingError } from '@openprim/commerce-marketplace-react/purchase'
import { preparePurchase, claimPurchaseCharge, recordPurchaseOutcome, getPurchase } from '@openprim/commerce-marketplace/purchase'
import { nativePurchaseFixture, client, listing, composition, input, visitor } from '../../commerce-marketplace/tools/purchase-proof-fixture.mjs'

const harness = await nativePurchaseFixture(), { db, pool } = harness
const toWire = value => JSON.parse(JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : item))
let reads = 0, preparations = 0, commitments = 0
function Surface() {
  const state = usePurchase()
  return createElement('section', { 'aria-busy': state.busy },
    createElement('p', { role: 'status' }, state.purchase?.state ?? 'empty'),
    createElement('button', { disabled: !state.canCommit }, 'Pay original purchase'),
    createElement('button', { disabled: !state.canCancel }, 'Cancel original purchase'),
    createElement('output', null, state.purchase?.totalMinor.toString() ?? ''))
}
try {
  const actor = await client(db), first = await listing(db), second = await listing(db), deps = composition()
  const server = {
    async prepare(request) {
      preparations++
      return toWire({ purchase: await db.transaction(tx => preparePurchase(tx, deps, actor, request, visitor)), paymentAction: null })
    },
    async commit(id) {
      commitments++
      const dispatch = await db.transaction(tx => claimPurchaseCharge(tx, deps, actor, id))
      if (dispatch?.request) {
        await pool.query('INSERT INTO purchase_proof_receipt VALUES($1,$2,$3,$4,$5,$6)',
          [`receipt-${id}`, dispatch.orderId, dispatch.provider, String(dispatch.request.amount), dispatch.request.currency, new Date()])
      }
      return toWire({ purchase: await getPurchase(db, actor, id), paymentAction: null })
    },
    async read(id) { reads++; return toWire({ purchase: await getPurchase(db, actor, id), paymentAction: null }) },
    async cancel() { throw new Error('This native consumer does not enable cancellation after commitment') },
  }
  const request = input([first, second], 'original-browser-purchase')
  const prepared = revivePurchaseResponse(await server.prepare(request))
  assert.equal(prepared.purchase.totalMinor, 2618n)
  assert.ok(prepared.purchase.createdAt instanceof Date)
  const before = renderToString(createElement(PurchaseProvider, { client: server, buyerUserId: actor.userId, scopeKey: 'session-a', initialResponse: prepared }, createElement(Surface)))
  assert.ok(before.includes('ready')); assert.ok(before.includes('2618'))
  assert.equal(reads, 0); assert.equal(preparations, 1); assert.equal(commitments, 0)
  assert.deepEqual(revivePurchaseResponse(await server.prepare(request)), prepared)
  const committed = revivePurchaseResponse(await server.commit(prepared.purchase.id))
  assert.equal(committed.purchase.state, 'committed')
  const local = normalizeRelativeUrl('/demo/../demo/pay/' + prepared.purchase.id + '?mode=confirm')
  const continuation = revivePurchaseResponse(toWire({ ...committed, paymentAction: { kind: 'redirect', url: local } }))
  assert.equal(continuation.paymentAction.url, '/demo/pay/' + prepared.purchase.id + '?mode=confirm')
  const localMarkup = renderToString(createElement(PurchaseProvider, { client: server, buyerUserId: actor.userId,
    scopeKey: 'local-payment', initialResponse: continuation }, createElement(Surface)))
  assert.ok(localMarkup.includes('committed'))
  assert.equal(commitments, 1); assert.equal(reads, 0)
  for (const unsafe of ['//elsewhere.example', '/%2f%2fevil.example', '/a/..//evil.example', '/%5cevil', '/%0aHeader']) {
    assert.throws(() => normalizeRelativeUrl(unsafe), isRelativeUrlError)
    assert.throws(() => revivePurchaseResponse({ ...committed, paymentAction: { kind: 'redirect', url: unsafe } }), isPurchaseBindingError)
  }
  assert.throws(() => revivePurchaseResponse({ ...committed, paymentAction: { kind: 'redirect', url: 'http://localhost/pay' } }), isPurchaseBindingError)
  console.log('SMOKE PASS: shared original relative URL and real native committed purchase continuation, same-owner SSR without new provider effects and malicious host/absolute HTTP rejection')

  const [receipt] = (await pool.query('SELECT * FROM purchase_proof_receipt WHERE id=$1 AND order_id=$2',
    [`receipt-${prepared.purchase.id}`, prepared.purchase.orderId])).rows
  assert.ok(receipt)
  await db.transaction(tx => recordPurchaseOutcome(tx, deps, prepared.purchase.id, { kind: 'paid', evidence: {
    kind: 'provider', provider: receipt.provider, providerRef: receipt.id, amountMinor: BigInt(receipt.amount_minor),
    currency: receipt.currency, settledAt: receipt.settled_at,
  } }))
  const paid = revivePurchaseResponse(await server.read(prepared.purchase.id))
  assert.equal(paid.purchase.state, 'paid'); assert.equal(paid.purchase.shipments.length, 2)
  const after = renderToString(createElement(PurchaseProvider, { client: server, buyerUserId: actor.userId, scopeKey: 'session-a', initialResponse: paid }, createElement(Surface)))
  assert.ok(after.includes('paid'))
  assert.equal((after.match(/disabled=""/g) ?? []).length, 2)
  assert.equal(commitments, 1); assert.equal(reads, 1)
  const foreign = await client(db)
  assert.equal(await getPurchase(db, foreign, prepared.purchase.id), null)
  assert.throws(() => renderToString(createElement(PurchaseProvider, { client: server, buyerUserId: foreign.userId,
    scopeKey: 'foreign-session', initialResponse: paid }, createElement(Surface))), isPurchaseBindingError)
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM purchase_proof_receipt')).rows[0].n, 1)
  console.log('SMOKE PASS: checkout-react/purchase compiled public exports, actual two-seller PostgreSQL purchase/payment wire, exact bigint and SSR state, no mount effects or browser payment authority')
} finally { await harness.stop() }
