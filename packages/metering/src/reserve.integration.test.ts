import { spawn, type ChildProcess } from 'child_process'
import { mkdtemp, rm } from 'fs/promises'
import { createServer } from 'net'
import { dirname, join } from 'path'
import { createRequire } from 'module'
import { tmpdir } from 'os'
import { sql, type SQLWrapper } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { initdbCached, postgresCommand, stopPostgres, trackPostgresPool } from '@tooling/pg-template'
import pg from 'pg'
import type { TransactionalDatabase } from '@openprim/db'
import { withTransactionIdentity } from '@openprim/db'
import {
  createMetering,
  isQuotaExhaustedError,
  meteringSchema,
  pushSchema,
} from './index.js'
import type {
  EntitlementPolicy,
  MeteringDatabase,
  MeteringSchema,
  PolicyStore,
  SubjectRef,
} from './index.js'

const SUBJECT: SubjectRef = { tenantId: 'tenant-interleave', account: 'account-interleave' }
const METER = 'api.calls'
const PERIOD = {
  id: 'period-interleave',
  startsAt: new Date('2026-07-01T00:00:00.000Z'),
  endsAt: new Date('2026-08-01T00:00:00.000Z'),
}
const NOW = new Date('2026-07-15T00:00:00.000Z')
const POLICY: EntitlementPolicy = {
  meter: METER,
  includedUnits: 10n,
  overage: 'deny',
  period: PERIOD,
  version: 'policy-interleave-v1',
}

function embeddedPlatformPackage(): string {
  const { platform, arch } = process
  if (platform === 'linux' && arch === 'x64') return 'linux-x64'
  if (platform === 'linux' && arch === 'arm64') return 'linux-arm64'
  if (platform === 'linux' && arch === 'arm') return 'linux-arm'
  if (platform === 'linux' && arch === 'ia32') return 'linux-ia32'
  if (platform === 'linux' && arch === 'ppc64') return 'linux-ppc64'
  if (platform === 'darwin' && arch === 'arm64') return 'darwin-arm64'
  if (platform === 'darwin' && arch === 'x64') return 'darwin-x64'
  if (platform === 'win32' && arch === 'x64') return 'windows-x64'
  throw new Error(`unsupported embedded-postgres platform: ${platform}-${arch}`)
}

function resolveBinDir(): string {
  const require = createRequire(import.meta.url)
  const packageName = `@embedded-postgres/${embeddedPlatformPackage()}`
  return join(dirname(require.resolve(packageName)), '..', 'native', 'bin')
}

const PG_ENV = { ...process.env, LC_ALL: 'C', LANG: 'C' }

async function getEphemeralPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close()
        reject(new Error('failed to allocate ephemeral port'))
        return
      }
      const port = address.port
      server.close((error) => (error ? reject(error) : resolve(port)))
    })
    server.on('error', reject)
  })
}

async function waitForPostgres(pool: pg.Pool): Promise<void> {
  let lastError: unknown
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      await pool.query('SELECT 1')
      return
    } catch (error) {
      lastError = error
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

async function startPg(): Promise<{
  db: TransactionalDatabase<MeteringSchema>
  pool: pg.Pool
  stop: () => Promise<void>
}> {
  const binDir = resolveBinDir()
  const extension = process.platform === 'win32' ? '.exe' : ''
  const initdbBin = join(binDir, `initdb${extension}`)
  const postgresBin = join(binDir, `postgres${extension}`)
  const dataDir = await mkdtemp(join(tmpdir(), 'metering-pg-'))
  const port = await getEphemeralPort()
  const user = 'test'

  let processHandle: ChildProcess | undefined
  let closePool: (() => Promise<void>) | undefined
  const stop = async () => {
    const results = await Promise.allSettled(closePool ? [closePool()] : [])
    await stopPostgres(processHandle)
    await rm(dataDir, { recursive: true, force: true })
    const failure = results.find(result => result.status === 'rejected')
    if (failure?.status === 'rejected') throw failure.reason
  }
  try {
    await initdbCached({ initdbBin, dataDir, user, args: ['-A', 'trust', '--no-sync'], env: PG_ENV })

    await new Promise<void>((resolve, reject) => {
      const command = postgresCommand(postgresBin,
        ['-D', dataDir, '-p', String(port), '-k', dataDir, '-c', 'listen_addresses='], PG_ENV)
      processHandle = spawn(command.file, command.args, { stdio: 'ignore', env: PG_ENV })
      processHandle.on('error', reject)
      processHandle.once('spawn', resolve)
    })

    const pool = new pg.Pool({
      host: dataDir,
      port,
      user,
      database: 'postgres',
      max: 2,
    })

    closePool = trackPostgresPool(pool)
    await waitForPostgres(pool)
    // Branded for real rather than cast: `TransactionalDatabase` now carries a `$platformTransaction`
    // marker, and a bare cast would assert a capability the object does not have. There is no public
    // node-postgres adapter, so this mirrors the content/fields real-PG harnesses.
    const db = withTransactionIdentity(
      drizzle(pool, { schema: meteringSchema }),
    ) as unknown as TransactionalDatabase<MeteringSchema>
    await pushSchema(db)

    return {
      db,
      pool,
      stop,
    }
  } catch (error) { await stop(); throw error }
}

function asBigint(value: unknown): bigint {
  return typeof value === 'bigint' ? value : BigInt(String(value))
}

async function waitForSecondConnection(pool: pg.Pool): Promise<void> {
  const deadline = Date.now() + 5_000
  while (pool.totalCount < 2 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  expect(pool.totalCount).toBeGreaterThanOrEqual(2)
}

describe('reserve concurrency (real Postgres)', () => {
  let db: TransactionalDatabase<MeteringSchema>
  let pool: pg.Pool | undefined
  let stop: (() => Promise<void>) | undefined

  beforeAll(async () => {
    const pgHarness = await startPg()
    db = pgHarness.db
    pool = pgHarness.pool
    stop = pgHarness.stop
  }, 120_000)

  afterAll(async () => {
    await stop?.()
  }, 30_000)

  it('serializes two connections before capacity check and never over-reserves', async () => {
    await db.execute(sql`
      INSERT INTO metering_counter (tenant_id, account, meter, period_id, committed, reserved)
      VALUES (${SUBJECT.tenantId}, ${SUBJECT.account}, ${METER}, ${PERIOD.id}, 0, 0)
    `)

    const policies: PolicyStore = { resolve: async () => POLICY }

    let releaseFirstTransaction!: () => void
    const firstTransactionReleased = new Promise<void>((resolve) => {
      releaseFirstTransaction = resolve
    })
    let firstCounterRead!: () => void
    const firstCounterReadCompleted = new Promise<void>((resolve) => {
      firstCounterRead = resolve
    })
    let secondCounterRead = false
    let secondCounterReadSignal!: () => void
    const secondCounterReadCompleted = new Promise<void>((resolve) => {
      secondCounterReadSignal = resolve
    })

    const firstDb = {
      transaction: async <T>(callback: (transaction: { execute: (query: SQLWrapper) => Promise<unknown> }) => Promise<T>) =>
        db.transaction(async (tx) => {
          let executeCount = 0
          return callback({
            execute: async (query) => {
              const result = await tx.execute(query)
              executeCount += 1
              if (executeCount === 2) {
                firstCounterRead()
                await firstTransactionReleased
              }
              return result
            },
          })
        }),
    } as unknown as MeteringDatabase<MeteringSchema>
    const secondDb = {
      transaction: async <T>(callback: (transaction: { execute: (query: SQLWrapper) => Promise<unknown> }) => Promise<T>) =>
        db.transaction(async (tx) => {
          let executeCount = 0
          return callback({
            execute: async (query) => {
              const result = await tx.execute(query)
              executeCount += 1
              if (executeCount === 2) {
                secondCounterRead = true
                secondCounterReadSignal()
              }
              return result
            },
          })
        }),
    } as unknown as MeteringDatabase<MeteringSchema>

    const firstMetering = createMetering({ db: firstDb, policies, clock: () => NOW })
    const secondMetering = createMetering({ db: secondDb, policies, clock: () => NOW })
    const firstReserve = firstMetering.reserve({
      subject: SUBJECT,
      meter: METER,
      units: 6n,
      idempotencyKey: 'reserve-a',
      expiresAt: new Date('2026-07-15T01:00:00.000Z'),
    })

    await firstCounterReadCompleted
    const secondReserve = secondMetering.reserve({
      subject: SUBJECT,
      meter: METER,
      units: 6n,
      idempotencyKey: 'reserve-b',
      expiresAt: new Date('2026-07-15T01:00:00.000Z'),
    })
    let secondReadBeforeRelease = false
    try {
      if (!pool) throw new Error('real Postgres pool was not initialized')
      await waitForSecondConnection(pool)
      await Promise.race([
        secondCounterReadCompleted,
        new Promise<void>((resolve) => setTimeout(resolve, 500)),
      ])
      secondReadBeforeRelease = secondCounterRead
    } finally {
      releaseFirstTransaction()
    }

    const results = await Promise.allSettled([firstReserve, secondReserve])
    expect(results[0]?.status).toBe('fulfilled')
    expect(results[1]?.status).toBe('rejected')
    expect(isQuotaExhaustedError((results[1] as PromiseRejectedResult).reason)).toBe(true)
    expect(secondReadBeforeRelease).toBe(false)

    const [counter] = await db.execute(sql`
      SELECT committed, reserved
      FROM metering_counter
      WHERE tenant_id = ${SUBJECT.tenantId}
        AND account = ${SUBJECT.account}
        AND meter = ${METER}
        AND period_id = ${PERIOD.id}
    `)
    const committed = asBigint(counter?.committed)
    const reserved = asBigint(counter?.reserved)
    expect(committed + reserved).toBeLessThanOrEqual(POLICY.includedUnits)
    expect(reserved).toBe(6n)
  })
})
