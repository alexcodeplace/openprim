import assert from 'node:assert/strict'
import Stripe from 'stripe'
import { stripe } from '@openprim/billing/stripe'
import { idempotencyKey } from '@openprim/billing'

// Explicit upstream transport fixture: SDK calls cannot reach a real provider or other host.
const calls = []
let receipt
const fetcher = async (input, init) => {
  const url = new URL(String(input)), method = init?.method ?? 'GET'
  assert.equal(url.origin, 'https://api.stripe.com')
  calls.push({ method, path: url.pathname })
  if (url.pathname === '/v1/payment_intents/pi_original') {
    assert.equal(method, 'GET'); assert.equal(receipt, undefined, 'The payment is read before any money moves')
    return new Response(JSON.stringify({ id: 'pi_original', object: 'payment_intent', metadata: { chargeKey: 'paid-charge' } }),
      { headers: { 'content-type': 'application/json', 'request-id': 'req_offline_payment' } })
  }
  assert.equal(url.pathname, '/v1/refunds')
  if (method === 'POST') {
    const body = new URLSearchParams(init.body), headers = new Headers(init.headers)
    assert.equal(body.get('payment_intent'), 'pi_original')
    assert.equal(body.get('amount'), '700')
    assert.equal(body.get('metadata[platformRefundKey]'), 'original-refund')
    assert.equal(body.get('reverse_transfer'), 'true'); assert.equal(body.get('refund_application_fee'), 'true')
    assert.equal(headers.get('idempotency-key'), 'original-refund')
    assert.equal(receipt, undefined, 'Only the original refund submission may write upstream')
    receipt = { id: 're_original', object: 'refund', amount: 700, currency: 'usd', status: 'succeeded',
      payment_intent: 'pi_original', metadata: { platformRefundKey: 'original-refund' } }
    return new Response(JSON.stringify(receipt), { headers: { 'content-type': 'application/json', 'request-id': 'req_offline_create' } })
  }
  assert.equal(method, 'GET'); assert.equal(url.searchParams.get('payment_intent'), 'pi_original')
  assert.equal(url.searchParams.get('limit'), '100')
  return new Response(JSON.stringify({ object: 'list', url: '/v1/refunds', has_more: false, data: receipt ? [receipt] : [] }),
    { headers: { 'content-type': 'application/json', 'request-id': 'req_offline_read' } })
}
const sdk = new Stripe('sk_test_offline_fixture', { httpClient: Stripe.createFetchHttpClient(fetcher), maxNetworkRetries: 0 })
const provider = stripe({ stripe: sdk, secretKey: 'sk_test_offline_fixture', webhookSecret: 'whsec_offline_fixture',
  resolvePaymentIntentId: async chargeKey => { assert.equal(chargeKey, 'original-charge'); return 'pi_original' } })
const original = { providerChargeId: 'pi_original', amountMinor: 700n, currency: 'USD', refundKey: 'original-refund' }
assert.deepEqual(await provider.reconcileRefund(original), { kind: 'pending_or_unknown' })
assert.equal(calls.filter(call => call.method === 'POST').length, 0)
const submitted = await provider.refund({ chargeKey: 'original-charge', refundId: 'native-refund', refundKey: original.refundKey,
  providerChargeId: original.providerChargeId, amount: 700n, currency: 'USD' })
assert.equal(submitted.refundKey, idempotencyKey(['refund', 'paid-charge', 're_original']), 'the key that the webhook gives this refund')
for (let attempt = 0; attempt < 3; attempt++) assert.deepEqual(await provider.reconcileRefund(original),
  { kind: 'confirmed', providerRefundId: 're_original', amountMinor: 700n, currency: 'USD' })
assert.equal(calls.filter(call => call.method === 'POST').length, 1)
assert.equal(calls.filter(call => call.method === 'GET' && call.path === '/v1/refunds').length, 4)
assert.equal(calls.filter(call => call.path.startsWith('/v1/payment_intents/')).length, 1)
console.log('SMOKE PASS: public Stripe adapter with actual SDK serialization, original refund correlation and canonical ledger key, four read-only recoveries and exactly one upstream submission; offline provider contract only')
