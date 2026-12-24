import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { sql, DrizzleQueryError } from 'drizzle-orm'
import { pgTable, integer } from 'drizzle-orm/pg-core'
import { runNeonNativeProfile, runNeonNativeNegative } from '../../test-support/run-neon-native-profile.mjs'
import { startNeonNativeFixture } from '../../test-support/neon-native-fixture.mjs'
import { Pool } from '@neondatabase/serverless'
import { createOwnedNeonLifecycle } from './neon-owned-lifecycle.js'
import { neonServerless } from './neon-serverless.js'

const context = vi.hoisted(() => ({ fixture: undefined as Awaited<ReturnType<typeof startNeonNativeFixture>> | undefined }))
vi.mock('@neondatabase/serverless', async (original) => {
  const native = await original<typeof import('@neondatabase/serverless')>()
  return {
    ...native,
    Pool: class extends native.Pool {
      constructor(...args: ConstructorParameters<typeof native.Pool>) {
        super(...args)
        this.Client = context.fixture!.clientClass(native.Client)
      }
    },
  }
})
const handles: { close(): Promise<void> }[] = []
beforeAll(async () => { context.fixture = await startNeonNativeFixture() })
afterAll(async () => {
  const results = await Promise.allSettled(handles.map((db) => db.close()))
  const failures = results.filter((result) => result.status === 'rejected').map((result) => result.reason)
  try {
    await context.fixture?.settle()
    expect(context.fixture?.inventory().sockets).toBe(0)
  } catch (error) { failures.push(error) }
  try { await context.fixture?.stop() } catch (error) { failures.push(error) }
  if (failures.length) throw new AggregateError(failures, 'native fixture cleanup failed')
})
async function closeSettled(db: { close(): Promise<void> }): Promise<void> {
  await db.close()
  await context.fixture!.settle()
  expect(context.fixture!.inventory()).toMatchObject({
    sockets: 0, closes: context.fixture!.state.allocations,
  })
}
function handle(poolConfig = { connectionTimeoutMillis: 300, query_timeout: 700, statement_timeout: 500 }) {
  const db = neonServerless('postgresql://test@fixture.invalid/postgres', undefined, { poolConfig })
  handles.push(db)
  return db
}
async function backend(db: ReturnType<typeof handle>): Promise<number> {
  return db.transaction(async (tx) => {
    const result = await tx.execute(sql`select pg_backend_pid() as pid`)
    const pid = Number(result[0]!.pid)
    context.fixture!.state.backendPids.add(pid)
    return pid
  })
}
function source(error: unknown): unknown {
  return error && typeof error === 'object' && Reflect.has(error, 'cause') ? Reflect.get(error, 'cause') : error
}

it('uses actual native WebSocket bytes, reuses only confirmed COMMIT and closes the actual socket', async () => {
  const db = handle()
  const first = await backend(db)
  expect(await backend(db)).toBe(first)
  await closeSettled(db)
  expect(context.fixture!.state.closes).toBe(context.fixture!.state.allocations)
})

it('applies server statement timeout and discards the failed checkout', async () => {
  const db = handle({ connectionTimeoutMillis: 300, query_timeout: 700, statement_timeout: 40 })
  const first = await backend(db)
  let failure: unknown
  try { await db.transaction(async (tx) => { await tx.execute(sql`select pg_sleep(0.2)`) }) } catch (error) { failure = error }
  expect(source(failure)).toMatchObject({ code: '57014' })
  expect(await backend(db)).not.toBe(first)
  await closeSettled(db)
})

it('times out a native connection attempt and observes failed-allocation actual close', async () => {
  context.fixture!.state.fault = 'connect-stall'
  const beforeFaults = context.fixture!.state.faultConsumed
  const db = handle({ connectionTimeoutMillis: 100, query_timeout: 700, statement_timeout: 500 })
  const started = performance.now()
  let failure: unknown
  try { await backend(db) } catch (error) { failure = error }
  finally { context.fixture!.state.fault = undefined }
  const elapsed = performance.now() - started
  expect(String(failure)).toMatch(/connection timeout|timeout exceeded when trying to connect/i)
  expect(context.fixture!.state.faultConsumed).toBe(beforeFaults + 1)
  expect(elapsed).toBeGreaterThanOrEqual(30)
  expect(elapsed).toBeLessThan(2000)
  await closeSettled(db)
})


it('cleans up failed BEGIN and subsequently checks out an isolated backend', async () => {
  const db = handle()
  const beforePids = new Set(context.fixture!.state.backendPids)
  const beforeFaults = context.fixture!.state.faultConsumed
  context.fixture!.state.fault = 'begin-fail'
  let failure: unknown
  try { await backend(db) } catch (error) { failure = error }
  finally { context.fixture!.state.fault = undefined }
  expect(failure).toBeInstanceOf(DrizzleQueryError)
  expect(context.fixture!.state.faultConsumed).toBe(beforeFaults + 1)
  const failedPids = [...context.fixture!.state.backendPids].filter((pid) => !beforePids.has(pid))
  expect(failedPids).toHaveLength(1)
  await context.fixture!.backendGone(failedPids)
  expect(failedPids).not.toContain(await backend(db))
  await closeSettled(db)
})

it('preserves body primary on failed rollback and proves subsequent-checkout isolation', async () => {
  const db = handle()
  const first = await backend(db)
  const primary = new Error('native body primary')
  context.fixture!.state.fault = 'rollback-fail'
  try {
    await expect(db.transaction(async (tx) => {
      await tx.execute(sql`insert into neon_deadline_proof values (1)`)
      throw primary
    })).rejects.toBe(primary)
  } finally { context.fixture!.state.fault = undefined }
  expect(await backend(db)).not.toBe(first)
  const rows = await context.fixture!.native.pool.query('select id from neon_deadline_proof where id=1')
  expect(rows.rows).toEqual([])
  await closeSettled(db)
})

it('treats lost COMMIT response as uncertain; native reconciliation proves committed effect', async () => {
  const db = handle()
  const first = await backend(db)
  context.fixture!.state.fault = 'lost-commit'
  try {
    await expect(db.transaction(async (tx) => {
      await tx.execute(sql`insert into neon_deadline_proof values (2)`)
    })).rejects.toBeDefined()
  } finally { context.fixture!.state.fault = undefined }
  const rows = await context.fixture!.native.pool.query('select id from neon_deadline_proof where id=2')
  expect(rows.rows).toEqual([{ id: 2 }])
  expect(await backend(db)).not.toBe(first)
  await closeSettled(db)
})

it('isolates native query waiting timeout below server statement timeout', async () => {
  const db = handle({ connectionTimeoutMillis: 300, query_timeout: 40, statement_timeout: 500 })
  const first = await backend(db)
  let failure: unknown
  const started = performance.now()
  try { await db.transaction(async (tx) => { await tx.execute(sql`select pg_sleep(0.2)`) }) }
  catch (error) { failure = error }
  expect(String(source(failure))).toMatch(/query read timeout/i)
  expect(performance.now() - started).toBeLessThan(1500)
  expect(await backend(db)).not.toBe(first)
  await closeSettled(db)
})

it('preserves actual native callback receiver through the owned query facade', async () => {
  const pool = new Pool({ connectionString: 'postgresql://test@fixture.invalid/postgres', connectionTimeoutMillis: 300 })
  const owned = createOwnedNeonLifecycle(pool, undefined)
  handles.push(owned)
  await owned.transaction(async (tx) => {
    const client = Reflect.get(Reflect.get(tx, 'session'), 'client')
    await new Promise<void>((resolve, reject) => {
      const returned = client.query('select pg_backend_pid() as pid', function (this: unknown, error: unknown, result: { rows: { pid: number }[] }) {
        expect(Reflect.get(this as object, 'text')).toBe('select pg_backend_pid() as pid')
        if (error) reject(error)
        else {
          expect(result.rows).toHaveLength(1)
          context.fixture!.state.backendPids.add(Number(result.rows[0]!.pid))
          resolve()
        }
      })
      expect(returned).toBeUndefined()
    })
  })
  await closeSettled(owned)
})


it('settles branded unawaited execute before confirming transaction completion', async () => {
  const db = handle()
  let settled = false
  await db.transaction(async (tx) => {
    void tx.execute(sql`select pg_sleep(0.1)`).then(
      () => { settled = true },
      () => { settled = true },
    )
  })
  expect(settled).toBe(true)
  await closeSettled(db)
})

it('blocks a deferred branded builder after native owned release', async () => {
  const db = handle()
  const table = pgTable('neon_deadline_proof', { id: integer('id') })
  let late!: { catch(callback: (error: unknown) => unknown): unknown }
  await db.transaction(async (tx) => {
    const builder = tx.select().from(table)
    late = builder
    void builder.catch(() => undefined)
  })
  expect(() => late.catch(() => undefined)).toThrow()
  await closeSettled(db)
})

it('pins actual WebSocket dispatch with fetch optimization enabled in an isolated owned process', async () => {
  const result = await runNeonNativeProfile()
  expect(result).toMatchObject({
    outcome: 'passed', enabledPoolQueryViaFetch: true, forbiddenHttpCalls: 0,
    unsupportedConstructorPreconnect: true, cleanupConfirmed: true,
  })
  expect(result.actualWebSocketOpens).toBeGreaterThan(0)
  expect(result.inventory.sockets).toBe(0)
}, 20000)

it.each(['timeout', 'leader-exit'] as const)('guards and settles an isolated negative child %s', async (mode) => {
  const result = await runNeonNativeNegative(mode)
  expect(result).toMatchObject({
    outcome: 'failed', identityObserved: true, guardedKill: true,
    cleanupConfirmed: true, groupEmpty: true, childClosed: true,
  })
  if (mode === 'leader-exit') {
    expect(result.trigger).toBe('exit')
    expect(result.result).toEqual({ code: 1, signal: null })
    expect(result.survivingDescendantObserved).toBe(true)
    expect(result.survivingDescendant).toMatchObject({ pgid: result.childPgid, sid: result.childPgid })
    expect(result.survivingDescendant!.pid).not.toBe(result.childPgid)
  } else {
    expect(result.trigger).toBe('deadline')
  }
})
it('reports unobservable child ownership finitely without signaling or claiming cleanup', async () => {
  const started = performance.now()
  const result = await runNeonNativeNegative('identity-unavailable')
  expect(result).toMatchObject({
    outcome: 'failed', identityObserved: false, guardedKill: false,
    cleanupConfirmed: false, groupEmpty: true, childClosed: true,
  })
  expect(performance.now() - started).toBeLessThan(1500)
})

it('settles a rejected signaling guard finitely using actual later child exit', async () => {
  const started = performance.now()
  const result = await runNeonNativeNegative('guard-rejected')
  expect(result).toMatchObject({
    outcome: 'failed', identityObserved: true, guardRejected: true, guardedKill: false,
    cleanupConfirmed: true, groupEmpty: true, childClosed: true,
  })
  expect(performance.now() - started).toBeLessThan(1500)
})

it('terminates before first connect and seals direct, deferred, prepared and captured pool entrypoints', async () => {
  const table = pgTable('neon_deadline_proof', { id: integer('id') })
  const db = neonServerless('postgresql://test@fixture.invalid/postgres', { table }, {
    poolConfig: { connectionTimeoutMillis: 300 },
  })
  handles.push(db)
  const before = context.fixture!.state.allocations
  const capturedConnect = db.$client.connect
  const capturedQuery = db.$client.query
  const deferred = db.select().from(table)
  const prepared = deferred.prepare('sealed_select')
  const relational = db.query.table.findMany()
  const termination = db.terminate()
  expect(db.terminate()).toBe(termination)
  await termination
  expect(() => capturedConnect()).toThrow('NEON_OWNED_CLIENT')
  expect(() => capturedQuery('select 1')).toThrow('NEON_OWNED_CLIENT')
  await expect(db.execute(sql`select 1`)).rejects.toBeDefined()
  await expect(deferred).rejects.toBeDefined()
  await expect(prepared.execute()).rejects.toBeDefined()
  await expect(relational).rejects.toBeDefined()
  await expect(db.transaction(async () => undefined)).rejects.toBeDefined()
  expect(context.fixture!.state.allocations).toBe(before)
  await closeSettled(db)
})

it('terminates an actual connecting transport while preserving its native acquisition outcome', async () => {
  context.fixture!.state.fault = 'connect-stall'
  const before = context.fixture!.state.faultConsumed
  const db = handle({ connectionTimeoutMillis: 1000, query_timeout: 1500, statement_timeout: 1200 })
  const acquisition = db.$client.connect()
  void acquisition.catch(() => undefined)
  try {
    await vi.waitFor(() => { expect(context.fixture!.state.faultConsumed).toBe(before + 1) })
    await db.terminate()
    await expect(acquisition).rejects.toBeDefined()
    await closeSettled(db)
  } finally { context.fixture!.state.fault = undefined }
})

it('settles a real queued native acquisition through its configured timeout after sealing', async () => {
  const pool = new Pool({
    connectionString: 'postgresql://test@fixture.invalid/postgres',
    max: 1, connectionTimeoutMillis: 150,
  })
  const owned = createOwnedNeonLifecycle(pool, undefined)
  handles.push(owned)
  const first = await pool.connect()
  const query = first.query
  const queued = pool.connect()
  void queued.catch(() => undefined)
  expect(pool.waitingCount).toBe(1)
  const termination = owned.terminate()
  expect(owned.terminate()).toBe(termination)
  await expect(queued).rejects.toThrow(/timeout exceeded when trying to connect/i)
  await termination
  expect(() => query('select 1')).toThrow('NEON_OWNED_CLIENT')
  first.release(true)
  await closeSettled(owned)
})

it('terminates direct nontransaction native work and independently observes its backend gone', async () => {
  const db = handle({ connectionTimeoutMillis: 300, query_timeout: 1500, statement_timeout: 1200 })
  const prior = new Set(context.fixture!.state.backendPids)
  const sleepAdmissions = context.fixture!.state.sleepAdmissions
  const operation = db.execute(sql`select pg_sleep(1)`)
  const observed = Promise.resolve(operation)
  void observed.catch(() => undefined)
  await vi.waitFor(() => {
    expect(context.fixture!.state.sleepAdmissions).toBe(sleepAdmissions + 1)
  })
  const activePids = [...context.fixture!.state.backendPids].filter((pid) => !prior.has(pid))
  expect(await context.fixture!.activeSleep(activePids)).toEqual(activePids)
  await db.terminate()
  await expect(observed).rejects.toBeDefined()
  const serverReceipt = await context.fixture!.backendGone([...context.fixture!.state.backendPids].filter((pid) => !prior.has(pid)))
  expect(serverReceipt.observedActive).toBe(true)
  expect(serverReceipt.elapsedMs).toBeLessThan(2500)
  console.info(JSON.stringify({ controlledServerSettlementAfterClientTermination: serverReceipt }))
  await closeSettled(db)
})

it('preserves active body primary after transport termination without waiting for callback JavaScript', async () => {
  const db = handle()
  let resume!: () => void
  let entered!: () => void
  const ready = new Promise<void>((resolve) => { entered = resolve })
  const body = new Promise<void>((resolve) => { resume = resolve })
  const primary = new Error('continuing native body primary')
  let escaped!: () => Promise<unknown>
  const operation = db.transaction(async (tx) => {
    const table = pgTable('neon_deadline_proof', { id: integer('id') })
    const prepared = tx.select().from(table).prepare('late_tx_select')
    escaped = () => prepared.execute()
    entered()
    await body
    throw primary
  })
  void operation.catch(() => undefined)
  await ready
  const close = db.close()
  const termination = db.terminate()
  expect(db.terminate()).toBe(termination)
  await termination
  await expect(Promise.resolve().then(escaped)).rejects.toBeDefined()
  await close
  resume()
  await expect(operation).rejects.toBe(primary)
  await closeSettled(db)
})

it('keeps a separate owned handle usable after terminating its neighbor', async () => {
  const first = handle()
  const second = handle()
  await backend(first)
  await backend(second)
  await first.terminate()
  expect(await backend(second)).toBeGreaterThan(0)
  await first.close()
  await closeSettled(second)
})

it.each(['begin-stall', 'commit-stall', 'rollback-stall'] as const)(
  'terminates an admitted native control query %s and preserves propagated body primary', async (fault) => {
    const db = handle({ connectionTimeoutMillis: 300, query_timeout: 1500, statement_timeout: 1200 })
    const primary = new Error('native rollback body primary')
    const before = context.fixture!.state.faultConsumed
    context.fixture!.state.fault = fault
    const operation = db.transaction(async () => {
      if (fault === 'rollback-stall') throw primary
      return 1
    })
    void operation.catch(() => undefined)
    try {
      await vi.waitFor(() => { expect(context.fixture!.state.faultConsumed).toBe(before + 1) })
      await db.terminate()
      if (fault === 'rollback-stall') await expect(operation).rejects.toBe(primary)
      else await expect(operation).rejects.toBeDefined()
      await closeSettled(db)
    } finally { context.fixture!.state.fault = undefined }
  },
)

it('seals nested and captured native callback query entrypoints during an active body', async () => {
  const db = handle()
  let resume!: () => void
  let entered!: () => void
  const ready = new Promise<void>((resolve) => { entered = resolve })
  const body = new Promise<void>((resolve) => { resume = resolve })
  let nested!: () => Promise<unknown>
  let captured!: (callback: (error: unknown) => void) => unknown
  const operation = db.transaction(async (tx) => {
    const checkout = await db.$client.connect()
    const native = checkout.query
    captured = (callback) => native('select 1', callback)
    checkout.release()
    nested = () => tx.transaction(async (inner) => inner.execute(sql`select 1`))
    entered()
    await body
  })
  void operation.catch(() => undefined)
  await ready
  await db.terminate()
  expect(() => captured(() => undefined)).toThrow('NEON_OWNED_CLIENT')
  await expect(Promise.resolve().then(nested)).rejects.toBeDefined()
  resume()
  await expect(operation).rejects.toBeDefined()
  await closeSettled(db)
})

it('reports the pinned native queue without a timeout as explicitly unsupported, never settled', async () => {
  const pool = new Pool({ connectionString: 'postgresql://test@fixture.invalid/postgres', max: 1 })
  const owned = createOwnedNeonLifecycle(pool, undefined)
  const first = await pool.connect()
  const queued = pool.connect()
  let acquisitionSettled = false
  void queued.then(() => { acquisitionSettled = true }, () => { acquisitionSettled = true })
  expect(pool.waitingCount).toBe(1)
  await expect(owned.terminate()).rejects.toMatchObject({ code: 'NEON_CLEANUP' })
  expect(acquisitionSettled).toBe(false)
  first.release(true)
  await expect(owned.close()).rejects.toMatchObject({ code: 'NEON_CLEANUP' })
  // This proves disposal of the observed transport only. The SDK queue Promise
  // remains outstanding: the termination result above is explicitly failure.
  await context.fixture!.settle()
})

it('discards a late successful native acquisition delivered after synchronous sealing', async () => {
  const pool = new Pool({ connectionString: 'postgresql://test@fixture.invalid/postgres', connectionTimeoutMillis: 300 })
  const owned = createOwnedNeonLifecycle(pool, undefined)
  handles.push(owned)
  const first = await pool.connect()
  first.release()
  let attempt: Promise<void> | undefined
  pool.once('acquire', () => { attempt = owned.terminate() })
  const late = pool.connect()
  void late.catch(() => undefined)
  await expect(late).rejects.toMatchObject({ code: 'NEON_OWNED_CLIENT' })
  expect(attempt).toBeDefined()
  await attempt
  await closeSettled(owned)
})

it('closes the real observed WebSocket after an injected SDK error has already produced native end', async () => {
  const db = handle()
  const checkout = await db.$client.connect()
  const before = context.fixture!.state.nativeEnds
  context.fixture!.injectClientSocketError()
  await vi.waitFor(() => { expect(context.fixture!.state.nativeEnds).toBe(before + 1) })
  expect(context.fixture!.clientSocketStates()).toEqual([WebSocket.OPEN])
  await db.terminate()
  expect(context.fixture!.clientSocketStates()).toEqual([])
  checkout.release(true)
  await closeSettled(db)
})

it('closes the real still-open socket of a failed native connecting allocation removed from the pool', async () => {
  context.fixture!.state.fault = 'startup-stall'
  const beforeFaults = context.fixture!.state.faultConsumed
  const beforeEnds = context.fixture!.state.nativeEnds
  const db = handle({ connectionTimeoutMillis: 1000, query_timeout: 1500, statement_timeout: 1200 })
  const acquisition = db.$client.connect()
  void acquisition.catch(() => undefined)
  try {
    await vi.waitFor(() => { expect(context.fixture!.state.faultConsumed).toBe(beforeFaults + 1) })
    expect(context.fixture!.clientSocketStates()).toEqual([WebSocket.OPEN])
    context.fixture!.injectClientSocketError()
    await expect(acquisition).rejects.toBeDefined()
    await vi.waitFor(() => { expect(context.fixture!.state.nativeEnds).toBe(beforeEnds + 1) })
    expect(db.$client.totalCount).toBe(0)
    expect(context.fixture!.clientSocketStates()).toEqual([WebSocket.OPEN])
    await db.terminate()
    expect(context.fixture!.clientSocketStates()).toEqual([])
    await closeSettled(db)
  } finally { context.fixture!.state.fault = undefined }
})

it.each(['raw', 'late'] as const)(
  'records real public release-listener failure on a %s native checkout without retry', async (mode) => {
    const pool = new Pool({ connectionString: 'postgresql://test@fixture.invalid/postgres', connectionTimeoutMillis: 300 })
    const owned = createOwnedNeonLifecycle(pool, undefined)
    const first = await pool.connect()
    const primary = new Error('owned public release listener failure')
    let releases = 0
    if (mode === 'late') first.release()
    pool.on('release', () => { releases += 1; throw primary })
    let attempt: Promise<void>
    if (mode === 'raw') {
      expect(() => first.release()).toThrow(primary)
      attempt = owned.terminate()
    } else {
      let reentered: Promise<void> | undefined
      pool.once('acquire', () => { reentered = owned.terminate() })
      await expect(pool.connect()).rejects.toMatchObject({ code: 'NEON_OWNED_CLIENT' })
      attempt = reentered!
    }
    await expect(attempt).rejects.toMatchObject({ code: 'NEON_CLEANUP', cause: primary })
    expect(releases).toBe(1)
    first.release(true)
    expect(releases).toBe(1)
    await expect(owned.close()).rejects.toMatchObject({ code: 'NEON_CLEANUP', cause: primary })
    // Native pool bookkeeping is deliberately not patched or retried. This is
    // an explicit failed cleanup receipt; independently observe real resources.
    await context.fixture!.settle()
  },
)

it('operation pre-expiry allocates no actual native transport', () => {
  const before = context.fixture!.state.allocations
  expect(() => neonServerless('postgresql://test@fixture.invalid/postgres', undefined, {
    operation: { signal: new AbortController().signal, remainingMs: () => 0 },
  })).toThrow(expect.objectContaining({ code: 'NEON_OPERATION', reason: 'expired' }))
  expect(context.fixture!.state.allocations).toBe(before)
})

it('operation abort seals an actual pending transaction and leaves another handle usable', async () => {
  const controller = new AbortController()
  const start = performance.now()
  const db = neonServerless('postgresql://test@fixture.invalid/postgres', undefined, {
    poolConfig: { connectionTimeoutMillis: 300, query_timeout: 2000, statement_timeout: 1500 },
    operation: { signal: controller.signal, remainingMs: () => 5000 - (performance.now() - start) },
  })
  handles.push(db)
  const independent = handle()
  const pid = await backend(db)
  let continued = false
  const pending = db.transaction(async (tx) => {
    await tx.execute(sql`select pg_sleep(1)`)
    continued = true
    await tx.execute(sql`select 1`)
  })
  void pending.catch(() => undefined)
  await vi.waitFor(async () => {
    const active = await context.fixture!.native.pool.query(
      'select state, query from pg_stat_activity where pid=$1', [pid],
    )
    expect(active.rows[0]).toMatchObject({ state: 'active', query: 'select pg_sleep(1)' })
  })
  controller.abort()
  await expect(pending).rejects.toBeDefined()
  await db.terminate()
  expect(continued).toBe(false)
  await context.fixture!.backendGone([pid])
  expect(await backend(independent)).toBeGreaterThan(0)
  await db.close()
  await closeSettled(independent)
})

it('earlier remaining-time admission actively terminates a real pending native statement', async () => {
  let remaining = 5000
  const db = neonServerless('postgresql://test@fixture.invalid/postgres', undefined, {
    poolConfig: { connectionTimeoutMillis: 300, query_timeout: 2000, statement_timeout: 1500 },
    operation: { signal: new AbortController().signal, remainingMs: () => remaining },
  })
  handles.push(db)
  const pid = await backend(db)
  remaining = 80
  const start = performance.now()
  await expect(db.transaction(async (tx) => {
    await tx.execute(sql`select pg_sleep(1)`)
  })).rejects.toBeDefined()
  await db.terminate()
  // Controlled local transport settlement, not deployed backend deadline proof.
  expect(performance.now() - start).toBeLessThan(1500)
  await context.fixture!.backendGone([pid])
  await closeSettled(db)
})
