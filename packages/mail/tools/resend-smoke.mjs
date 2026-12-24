import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resend } from '@openprim/mail/resend'

const captured = [], key = 'offline-public-fixture'
let rejected = false
const adapter = resend(key, {
  fetch: async (url, init) => {
    assert.equal(url, 'https://api.resend.com/emails')
    assert.equal(init.method, 'POST'); assert.equal(init.redirect, 'manual'); assert.equal(init.cache, 'no-store'); assert.equal(init.credentials, 'omit')
    assert.ok(init.signal instanceof AbortSignal)
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + key)
    captured.push({ body: JSON.parse(init.body), key: new Headers(init.headers).get('idempotency-key') })
    return new Response(JSON.stringify(rejected ? { message: 'untrusted-provider-diagnostic' } : { id: 'message-original' }),
      { status: rejected ? 503 : 200, headers: { 'content-type': 'application/json' } })
  },
})
const message = { from: 'from@example.com', to: 'to@example.com', subject: 'Original', text: 'Original body',
  replyTo: 'reply@example.com', idempotencyKey: 'original-public-send' }
assert.deepEqual(await adapter.send(message), { id: 'message-original', provider: 'resend' })
assert.deepEqual(captured, [{ body: { from: message.from, to: [message.to], subject: message.subject, text: message.text, reply_to: message.replyTo }, key: message.idempotencyKey }])
rejected = true
await assert.rejects(adapter.send(message), error => error.name === 'MailProviderError' && error.provider === 'resend'
  && error.message === 'resend request failed' && error.retryable === true && error.cause.status === 503
  && !JSON.stringify(error).includes('untrusted-provider-diagnostic'))
assert.equal(captured.length, 2)
assert.doesNotMatch(readFileSync(new URL('../dist/resend.js', import.meta.url), 'utf8'), /from\s*['"]resend['"]|new Resend\(/)
console.log('SMOKE PASS: compiled original Resend mail mapping and same delivery key, fixed bounded native request, safe failure without extra submission and no runtime SDK import; no external email sent')
