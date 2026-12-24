import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { VendorSettlementProvider, useVendorSettlement, reviveVendorWorkspace, isVendorBindingError } from '@openprim/commerce-marketplace-react/settlement'
import { marketplaceSettlementSchema, getVendorProfile, getVendorBalances, listVendorEarnings, listVendorPayouts,
  getVendorDestinations, reconcileMarketplaceEarnings, recordVerifiedVendorDestination, requestVendorPayout,
  cancelVendorPayout, matureVendorAccount, reviewVendor } from '@openprim/commerce-marketplace/settlement'
import { setup, listing, prepare, pay, confirm, admin } from '../../commerce-marketplace/tools/settlement-fixture.mjs'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'

const harness = await startNativeProofDatabase(marketplaceSettlementSchema, setup), { db } = harness
const wire = value => JSON.parse(JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : item))
let reads = 0, requests = 0
function Surface() {
  const state = useVendorSettlement(), account = state.data?.balances[0]
  return createElement('section', { 'aria-busy': state.pending },
    createElement('p', { role: 'status' }, state.data?.profile?.status ?? 'empty'),
    createElement('output', null, account?.maturedMinor.toString() ?? ''),
    createElement('button', { disabled: state.pending || state.needsReload || state.data?.profile?.status !== 'approved' || account?.account.status !== 'active' }, 'Request payout review'))
}
try {
  const seller = await listing(db), context = await pay(db, await prepare(db, [seller]))
  await confirm(db, context, [seller.vendorId])
  await db.transaction(tx => reconcileMarketplaceEarnings(tx, context.config, context.purchase.id))
  await db.transaction(tx => recordVerifiedVendorDestination(tx, { vendorId: seller.vendorId, operationId: 'verified-destination',
    provider: 'fixture', currency: 'EUR', recipient: { kind: 'account', id: 'original-native-recipient' },
    verifiedOwnerUserId: seller.actor.userId, verificationRef: 'native-verifier-reference', verifiedAt: new Date() }))
  async function snapshot() {
    return wire({ profile: await getVendorProfile(db, seller.actor), balances: await getVendorBalances(db, seller.actor),
      earnings: await listVendorEarnings(db, seller.actor, { limit: 20 }), payouts: await listVendorPayouts(db, seller.actor, { limit: 20 }),
      destinations: await getVendorDestinations(db, seller.actor) })
  }
  const client = {
    async read() { reads++; return snapshot() },
    async apply() { throw new Error('Existing approved seller cannot become a new application') },
    async saveShipping() { throw new Error('This native consumer uses its stored original shipping') },
    async requestPayout(input) { requests++; await db.transaction(tx => requestVendorPayout(tx, seller.actor, input)); return snapshot() },
    async cancelPayout(id) { await db.transaction(tx => cancelVendorPayout(tx, seller.actor, id)); return snapshot() },
    async mature(currency) { await db.transaction(tx => matureVendorAccount(tx, seller.actor, currency, 100)); return snapshot() },
  }
  const initial = reviveVendorWorkspace(await snapshot())
  assert.equal(initial.balances[0].maturedMinor, 900n); assert.equal(initial.earnings.items[0].originalMinor, 900n)
  const html = renderToString(createElement(VendorSettlementProvider, { client, userId: seller.actor.userId,
    scopeKey: 'actual-session', initialData: initial }, createElement(Surface)))
  assert.ok(html.includes('approved') && html.includes('900')); assert.equal(reads, 0); assert.equal(requests, 0)
  const requested = reviveVendorWorkspace(await client.requestPayout({ operationId: 'same-request', currency: 'EUR', amountMinor: 100n }))
  assert.equal(requested.payouts.items[0].state, 'ready'); assert.equal(requested.balances[0].maturedMinor, 800n)
  const replay = reviveVendorWorkspace(await client.requestPayout({ operationId: 'same-request', currency: 'EUR', amountMinor: 100n }))
  assert.equal(replay.payouts.items.length, 1); assert.equal(replay.payouts.items[0].payoutId, requested.payouts.items[0].payoutId)
  const cancelled = reviveVendorWorkspace(await client.cancelPayout(requested.payouts.items[0].payoutId))
  assert.equal(cancelled.payouts.items[0].state, 'cancelled'); assert.equal(cancelled.balances[0].maturedMinor, 900n)
  await db.transaction(tx => reviewVendor(tx, admin, { vendorId: seller.vendorId, operationId: 'suspend-native', action: 'suspend', reason: 'manual-review' }))
  const frozen = reviveVendorWorkspace(await client.read({}))
  assert.equal(frozen.profile.status, 'suspended'); assert.equal(frozen.balances[0].account.status, 'frozen')
  assert.equal(frozen.balances[0].withdrawableMinor, 900n)
  const frozenHtml = renderToString(createElement(VendorSettlementProvider, { client, userId: seller.actor.userId,
    scopeKey: 'actual-session', initialData: frozen }, createElement(Surface)))
  assert.ok(frozenHtml.includes('900') && frozenHtml.includes('disabled=""'))
  await assert.rejects(client.requestPayout({ operationId: 'after-suspend', currency: 'EUR', amountMinor: 100n }))
  assert.throws(() => renderToString(createElement(VendorSettlementProvider, { client, userId: context.buyer.userId,
    scopeKey: 'buyer-session', initialData: frozen }, createElement(Surface))), isVendorBindingError)
  console.log('SMOKE PASS: marketplace-react/settlement compiled public exports, actual seller earnings and original payout replay, preserved frozen projection, SSR without requests and buyer isolation')
} finally { await harness.stop() }
