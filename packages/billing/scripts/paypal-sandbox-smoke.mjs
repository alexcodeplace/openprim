// Takes one payment in PayPal's sandbox: order, your approval in the browser, capture, partial refund, refund of the rest.
// It reads the client ID and secret of a sandbox app from the environment and only talks to the sandbox.
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { paypal as openprimPaypal } from '@openprim/billing/paypal'

const { PAYPAL_CLIENT_ID: clientId, PAYPAL_CLIENT_SECRET: clientSecret, PAYPAL_MERCHANT_ID: merchantId } = process.env
if (!clientId || !clientSecret) {
  console.error('Set PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET. You find them at https://developer.paypal.com/dashboard/applications/sandbox')
  process.exit(1)
}

const paypal = openprimPaypal({
  clientId, clientSecret, webhookId: 'not-used', apiBaseUrl: 'https://api-m.sandbox.paypal.com', ...(merchantId ? { merchantId } : {}),
})
const charge = { chargeKey: `charge:${crypto.randomUUID()}`, amount: 1250n, currency: 'USD' }

/** Asks every five seconds until the answer is the expected one, and returns the last answer. */
async function until(expected, ask, seconds = 30) {
  const end = Date.now() + seconds * 1000
  for (;;) {
    const answer = await ask()
    if (expected(answer) || Date.now() > end) return answer
    await sleep(5000)
  }
}

async function refund(name, amount, providerChargeId) {
  const request = { refundKey: `refund:${crypto.randomUUID()}`, refundId: crypto.randomUUID(), chargeKey: charge.chargeKey, providerChargeId, amount, currency: 'USD' }
  const result = await paypal.refund(request)
  console.log(name, result)
  assert.deepEqual([result.kind, result.amount, result.currency], ['refunded', amount, charge.currency], name)
  assert.deepEqual(await paypal.refund(request), result, `${name}, asked for again, is the same refund`)
  const lookup = { providerChargeId, refundKey: request.refundKey, amountMinor: amount, currency: charge.currency }
  const found = await until((answer) => answer.kind === 'confirmed', () => paypal.reconcileRefund(lookup))
  assert.deepEqual([found.kind, found.providerRefundId], ['confirmed', result.providerRef], `${name}, looked up`)
}

try {
  const start = () => paypal.charge({ ...charge, paypal: { returnUrl: 'https://example.com/paid', cancelUrl: 'https://example.com/cancelled' } })
  const order = await start()
  console.log('order', order)
  assert.equal(order.kind, 'requires_client_action')
  assert.equal((await start()).providerRef, order.providerRef, 'the same key gets the same order')

  const request = { ...charge, providerRef: order.providerRef }
  assert.equal(await paypal.readCapture(request), null, 'nothing is taken before the approval')
  assert.equal((await paypal.captureOrder(request)).kind, 'requires_client_action', 'nothing is captured before the approval')

  console.log(`\nOpen this page, log in with the personal account of your sandbox and pay 12.50 USD:\n\n  ${order.clientSecret}\n`)
  let last
  const paid = await until((answer) => answer.kind === 'settled', async () => {
    const answer = await paypal.captureOrder(request)
    if (answer.kind !== last) console.log('capture', answer)
    if (answer.kind === 'pending') console.log('PayPal holds the payment. Accept it in the business account at https://www.sandbox.paypal.com')
    last = answer.kind
    return answer
  }, 15 * 60)
  assert.deepEqual([paid.kind, paid.amount, paid.currency], ['settled', charge.amount, charge.currency], 'the payment within 15 minutes')
  assert.deepEqual(await paypal.captureOrder(request), paid, 'a second capture returns the same payment')
  assert.deepEqual(await paypal.readCapture(request), paid, 'reading returns the same payment')

  await refund('partial refund', 250n, paid.providerRef)
  const partly = await until((answer) => answer.refundedAmount === 250n, () => paypal.readCapture(request))
  assert.deepEqual(partly, { ...paid, refundedAmount: 250n }, 'the payment after the partial refund')

  await refund('refund of the rest', 1000n, paid.providerRef)
  const refunded = await until((answer) => answer.kind === 'refunded', () => paypal.readCapture(request))
  console.log('after both refunds', refunded)
  assert.equal(refunded.kind, 'refunded')
  console.log('\nSANDBOX PASS: order, approval, capture, partial refund and full refund')
} catch (error) {
  console.error(`\nSANDBOX FAIL: ${error.name}: ${error.message}`)
  if (error.body) console.error('PayPal said:', JSON.stringify(error.body, null, 2))
  process.exit(1)
}
