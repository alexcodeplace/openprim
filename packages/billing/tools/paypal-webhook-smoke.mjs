import assert from 'node:assert/strict'
import { crc32 } from 'node:zlib'
import { ingestWebhook } from '@openprim/billing'
import { paypal as openprimPaypal } from '@openprim/billing/paypal'

// The PayPal entry is built apart from the main one, so only the built files show whether the two still understand each other.
const { privateKey, publicKey } = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])
const pem = `-----BEGIN PUBLIC KEY-----\n${Buffer.from(await crypto.subtle.exportKey('spki', publicKey)).toString('base64')}\n-----END PUBLIC KEY-----`
const paypal = openprimPaypal({ clientId: 'id', clientSecret: 'secret', webhookId: 'WH-OFFLINE', fetch: async () => new Response(pem) })

const body = JSON.stringify({ id: 'WH-1', event_type: 'CHECKOUT.ORDER.APPROVED', resource: { id: 'ORDER1' } })
const time = new Date().toISOString()
const signature = Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(`t-1|${time}|WH-OFFLINE|${crc32(body)}`))).toString('base64')
const signed = { 'paypal-auth-algo': 'SHA256withRSA', 'paypal-cert-url': 'https://api-m.paypal.com/v1/notifications/certs/CERT-1',
  'paypal-transmission-id': 't-1', 'paypal-transmission-sig': signature, 'paypal-transmission-time': time }

const seen = []
const deliver = async (headers, content = body) => (await ingestWebhook(
  new Request('https://shop.example/webhooks/paypal', { method: 'POST', headers, body: content }),
  { provider: paypal, dedupStore: { claim: async () => 'won', markProcessed: async () => {} }, dispatch: async (event) => { seen.push(event.eventId) }, ledger: {}, db: {} },
)).status

assert.equal(await deliver(signed), 200, 'a signed PayPal webhook')
assert.deepEqual(seen, ['WH-1'])
assert.equal(await deliver({}), 400, 'a PayPal webhook without a signature')
assert.equal(await deliver(signed, body.replace('ORDER1', 'ORDER2')), 400, 'a PayPal webhook with another content than the signed one')
assert.equal(await deliver({ ...signed, 'paypal-cert-url': 'https://certs.example/CERT-1' }), 400, 'a PayPal webhook with a foreign certificate')
assert.deepEqual(seen, ['WH-1'])
console.log('SMOKE PASS: PayPal webhook signatures through the built entries')
