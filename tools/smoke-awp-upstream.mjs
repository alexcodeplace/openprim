import assert from 'node:assert/strict'
import { createRealtime } from '@openprim/realtime/client'
import { configField, defineConfig, readConfig } from '@openprim/util/config'
import { createLogger } from '@openprim/util/logger'
import { createErrorReporter } from '@openprim/util/error-reporter'
import { createCaptureErrorReporterTransport } from '@openprim/util/error-reporter/testing'
import { claimIdempotency, releaseIdempotencyClaim } from '@openprim/util/idempotency'
import { MemoryIdempotencyStore } from '@openprim/util/idempotency/testing'

// This smoke intentionally imports by package name so a missing/broken exports-map entry fails here.
class SmokeSocket {
  readyState = 0
  sent = []
  onopen = null
  onclose = null
  onmessage = null
  onerror = null
  closeCode = undefined

  open() {
    this.readyState = 1
    this.onopen?.(new Event('open'))
  }
  emit(data) {
    this.onmessage?.({ data })
  }
  send(data) {
    this.sent.push(data)
  }
  close(code) {
    this.readyState = 3
    this.closeCode = code
  }
}

const sockets = []
const realtime = createRealtime('wss://smoke.invalid/realtime', {
  reconnect: false,
  createWebSocket() {
    const socket = new SmokeSocket()
    sockets.push(socket)
    return socket
  },
})
const releaseA = realtime.retain()
const releaseB = realtime.retain()
assert.equal(sockets.length, 1, 'multiple owners must share one browser socket')
let frames = 0
realtime.subscribe(() => { frames += 1 })
sockets[0].open()
sockets[0].emit('{"v":1,"type":"smoke"}')
assert.equal(frames, 1)
assert.equal(realtime.send('ping'), true)
releaseA()
assert.equal(sockets[0].closeCode, undefined)
releaseB()
assert.equal(sockets[0].closeCode, 1000)

const config = readConfig(
  defineConfig({
    PORT: configField.number(),
    ENABLED: configField.boolean({ default: false }),
  }),
  { PORT: '8080' },
)
assert.deepEqual(config, { PORT: 8080, ENABLED: false })

const records = []
createLogger({
  context: { service: 'smoke' },
  write: (record) => records.push(record),
  now: () => new Date('2026-08-19T00:00:00.000Z'),
}).info('ready')
assert.deepEqual(records[0], {
  service: 'smoke',
  timestamp: '2026-08-19T00:00:00.000Z',
  level: 'info',
  message: 'ready',
})

const captureTransport = createCaptureErrorReporterTransport()
const reporter = createErrorReporter({
  context: { service: 'smoke' },
  transport: captureTransport,
  now: () => new Date('2026-08-19T00:00:00.000Z'),
})
assert.deepEqual(await reporter.report(new Error('smoke failure')), { ok: true })
assert.equal(captureTransport.events[0].error.message, 'smoke failure')
assert.equal(captureTransport.events[0].context.service, 'smoke')

const idempotencyStore = new MemoryIdempotencyStore()
const claim = await claimIdempotency(idempotencyStore, 'smoke:1', {
  ttlMs: 10_000,
  staleAfterMs: 5_000,
  now: () => 1_000,
  generateToken: () => 'smoke-token',
})
assert.equal(claim.status, 'claimed')
assert.equal((await claimIdempotency(idempotencyStore, 'smoke:1', {
  ttlMs: 10_000,
  staleAfterMs: 5_000,
  now: () => 1_000,
  generateToken: () => 'unused-token',
})).status, 'duplicate')
assert.equal(await releaseIdempotencyClaim(idempotencyStore, claim.claim), true)

console.log('SMOKE PASS: realtime/client + all approved AWP util subpaths and testing seams')
