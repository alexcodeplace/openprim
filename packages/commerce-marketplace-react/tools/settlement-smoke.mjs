import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { SellerSettlementProvider, useSellerSettlement, reviveSellerWorkspace, isSellerBindingError } from '@openprim/commerce-marketplace-react/settlement'
import { marketplaceSettlementSchema, getSellerProfile, getSellerBalances, listSellerEarnings, listSellerPayouts,
  getSellerDestinations, reconcileMarketplaceEarnings, recordVerifiedSellerDestination, requestSellerPayout,
  cancelSellerPayout, matureSellerAccount, reviewSeller } from '@openprim/commerce-marketplace/settlement'
import { setup, listing, prepare, pay, confirm, admin } from '../../commerce-marketplace/tools/settlement-fixture.mjs'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'

const harness = await startNativeProofDatabase(marketplaceSettlementSchema, setup), { db } = harness
const wire = value => JSON.parse(JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : item))
let reads = 0, requests = 0
function Surface() {
  const state = useSellerSettlement(), account = state.data?.balances[0]
  return createElement('section', { 'aria-busy': state.pending },
    createElement('p', { role: 'status' }, state.data?.profile?.status ?? 'empty'),
    createElement('output', null, account?.maturedMinor.toString() ?? ''),
    createElement('button', { disabled: state.pending || state.needsReload || state.data?.profile?.status !== 'approved' || account?.account.status !== 'active' }, 'Request payout review'))
}
try {
  const seller = await listing(db), context = await pay(db, await prepare(db, [seller]))
  await confirm(db, context, [seller.vendorId])
  await db.transaction(tx => reconcileMarketplaceEarnings(tx, context.config, context.purchase.id))
  await db.transaction(tx => recordVerifiedSellerDestination(tx, { vendorId: seller.vendorId, operationId: 'verified-destination',
    provider: 'fixture', currency: 'EUR', recipient: { kind: 'account', id: 'original-native-recipient' },
    verifiedOwnerUserId: seller.actor.userId, verificationRef: 'native-verifier-reference', verifiedAt: new Date() }))
  async function snapshot() {
    return wire({ profile: await getSellerProfile(db, seller.actor), balances: await getSellerBalances(db, seller.actor),
      earnings: await listSellerEarnings(db, seller.actor, { limit: 20 }), payouts: await listSellerPayouts(db, seller.actor, { limit: 20 }),
      destinations: await getSellerDestinations(db, seller.actor) })
  }
  const client = {
    async read() { reads++; return snapshot() },
    async apply() { throw new Error('Existing approved seller cannot become a new application') },
    async saveShipping() { throw new Error('This native consumer uses its stored original shipping') },
    async requestPayout(input) { requests++; await db.transaction(tx => requestSellerPayout(tx, seller.actor, input)); return snapshot() },
    async cancelPayout(id) { await db.transaction(tx => cancelSellerPayout(tx, seller.actor, id)); return snapshot() },
    async mature(currency) { await db.transaction(tx => matureSellerAccount(tx, seller.actor, currency, 100)); return snapshot() },
  }
  const initial = reviveSellerWorkspace(await snapshot())
  assert.equal(initial.balances[0].maturedMinor, 900n); assert.equal(initial.earnings.items[0].originalMinor, 900n)
  const html = renderToString(createElement(SellerSettlementProvider, { client, userId: seller.actor.userId,
    scopeKey: 'actual-session', initialData: initial }, createElement(Surface)))
  assert.ok(html.includes('approved') && html.includes('900')); assert.equal(reads, 0); assert.equal(requests, 0)
  const requested = reviveSellerWorkspace(await client.requestPayout({ operationId: 'same-request', currency: 'EUR', amountMinor: 100n }))
  assert.equal(requested.payouts.items[0].state, 'ready'); assert.equal(requested.balances[0].maturedMinor, 800n)
  const replay = reviveSellerWorkspace(await client.requestPayout({ operationId: 'same-request', currency: 'EUR', amountMinor: 100n }))
  assert.equal(replay.payouts.items.length, 1); assert.equal(replay.payouts.items[0].payoutId, requested.payouts.items[0].payoutId)
  const cancelled = reviveSellerWorkspace(await client.cancelPayout(requested.payouts.items[0].payoutId))
  assert.equal(cancelled.payouts.items[0].state, 'cancelled'); assert.equal(cancelled.balances[0].maturedMinor, 900n)
  await db.transaction(tx => reviewSeller(tx, admin, { vendorId: seller.vendorId, operationId: 'suspend-native', action: 'suspend', reason: 'manual-review' }))
  const frozen = reviveSellerWorkspace(await client.read({}))
  assert.equal(frozen.profile.status, 'suspended'); assert.equal(frozen.balances[0].account.status, 'frozen')
  assert.equal(frozen.balances[0].withdrawableMinor, 900n)
  const frozenHtml = renderToString(createElement(SellerSettlementProvider, { client, userId: seller.actor.userId,
    scopeKey: 'actual-session', initialData: frozen }, createElement(Surface)))
  assert.ok(frozenHtml.includes('900') && frozenHtml.includes('disabled=""'))
  await assert.rejects(client.requestPayout({ operationId: 'after-suspend', currency: 'EUR', amountMinor: 100n }))
  assert.throws(() => renderToString(createElement(SellerSettlementProvider, { client, userId: context.buyer.userId,
    scopeKey: 'buyer-session', initialData: frozen }, createElement(Surface))), isSellerBindingError)
  console.log('SMOKE PASS: marketplace-react/settlement compiled public exports, actual seller earnings and original payout replay, preserved frozen projection, SSR without requests and buyer isolation')
} finally { await harness.stop() }
