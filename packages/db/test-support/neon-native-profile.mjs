import assert from 'node:assert/strict'
import { neonConfig } from '@neondatabase/serverless'
import { sql } from 'drizzle-orm'
import { createNeonServerlessClient, isNeonOwnedClientError, isNeonCleanupError } from '../dist/postgres/neon-serverless.js'
import { startNeonNativeFixture } from './neon-native-fixture.mjs'

// This process alone owns fixture global configuration. Production code never
// writes it. Network fetch is forbidden so a lost WS pin cannot contact a service.
const fixture = await startNeonNativeFixture()
const handles = []
let fetchCalls = 0
globalThis.fetch = async () => { fetchCalls += 1; throw new Error('fixture forbids HTTP') }
Object.assign(neonConfig, fixture.transportConfig())
neonConfig.poolQueryViaFetch = true
assert.equal(neonConfig.poolQueryViaFetch, true)
let primary
try {
  const db = createNeonServerlessClient({
    connectionString: 'postgresql://test@fixture.invalid/postgres',
    poolConfig: { connectionTimeoutMillis: 300, query_timeout: 700, statement_timeout: 500 },
  })
  handles.push(db)
  const [row] = await db.execute(sql`select 1 as value, pg_backend_pid() as pid`)
  assert.equal(row.value, 1)
  fixture.state.backendPids.add(Number(row.pid))
  await db.transaction(async (tx) => { await tx.execute(sql`select 1`) })
  assert.equal(fetchCalls, 0)
  assert.ok(fixture.state.opens > 0)
  await db.close()
  await fixture.settle()

  // Unsupported constructor has a fixed safe preconnect error, no allocation.
  neonConfig.webSocketConstructor = undefined
  globalThis.WebSocket = undefined
  const before = fixture.state.allocations
  const unsupported = createNeonServerlessClient({
    connectionString: 'postgresql://test@fixture.invalid/postgres', poolConfig: {},
  })
  await assert.rejects(unsupported.transaction(async () => undefined),
    (error) => isNeonOwnedClientError(error) && error.reason === 'unsupported-transport')
  await assert.rejects(unsupported.close(), isNeonCleanupError)
  assert.equal(fixture.state.allocations, before)
  assert.equal(fetchCalls, 0)
} catch (error) { primary = error }
const results = await Promise.allSettled(handles.map((db) => db.close()))
const cleanupFailures = results.filter((result) => result.status === 'rejected').map((result) => result.reason)
try { await fixture.settle() } catch (error) { cleanupFailures.push(error) }
const inventory = fixture.inventory()
try { await fixture.stop() } catch (error) { cleanupFailures.push(error) }
if (primary || cleanupFailures.length) {
  process.stdout.write(JSON.stringify({ outcome: 'failed', primaryClass: primary?.constructor?.name,
    cleanupFailureCount: cleanupFailures.length, inventory }) + '\n')
  process.exitCode = 1
} else {
  process.stdout.write(JSON.stringify({ outcome: 'passed', enabledPoolQueryViaFetch: true,
    actualWebSocketOpens: fixture.state.opens, forbiddenHttpCalls: fetchCalls,
    unsupportedConstructorPreconnect: true, inventory }) + '\n')
}
