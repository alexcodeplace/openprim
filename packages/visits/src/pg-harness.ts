import { execSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { arch, platform, tmpdir } from 'node:os'
import { join } from 'node:path'
import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import { withTransactionIdentity, type TransactionalDatabase } from '@openprim/db'
import { initdbCached, postgresCommand, stopPostgres, trackPostgresPool } from '@tooling/pg-template'
import { visitsSchema, type VisitsSchema } from './schema.js'

async function getBins(): Promise<{ initdb: string; postgres: string }> {
  if (platform() === 'linux' && arch() === 'x64') {
    return import('@embedded-postgres/linux-x64')
  }
  throw new Error(`unsupported platform for embedded-postgres harness: ${platform()}-${arch()}`)
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (!addr || typeof addr === 'string') {
        server.close(() => reject(new Error('failed to allocate port')))
        return
      }
      const { port } = addr
      server.close(() => resolve(port))
    })
  })
}

function bestLocale(): string {
  if (platform() === 'win32') return 'C'
  try {
    const available = new Set(
      execSync('locale -a', { encoding: 'utf-8' })
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean),
    )
    if (available.has('en_US.UTF-8')) return 'en_US.UTF-8'
    if (available.has('C.UTF-8')) return 'C.UTF-8'
    if (available.has('en_US.utf8')) return 'en_US.utf8'
  } catch {
    // fall through
  }
  return 'C'
}

async function waitForPg(conn: { host: string; port: number }, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const client = new pg.Client({ host: conn.host, port: conn.port, user: 'test', database: 'postgres' })
      await client.connect()
      await client.end()
      return
    } catch {
      await new Promise((r) => setTimeout(r, 200))
    }
  }
  throw new Error('postgres did not become ready in time')
}

export async function startPg(options: { poolMax?: number } = {}): Promise<{
  db: TransactionalDatabase<VisitsSchema>
  stop: () => Promise<void>
}> {
  const { initdb, postgres: postgresBin } = await getBins()
  const port = await freePort()
  const dataDir = await mkdtemp(join(tmpdir(), 'visits-pg-'))

  const locale = bestLocale()
  const localeEnv = { ...process.env, LC_ALL: 'C', LC_MESSAGES: locale, LANG: 'C' }

  let proc: ChildProcess | undefined
  const closePools: Array<() => Promise<void>> = []
  const stop = async () => {
    const results = await Promise.allSettled(closePools.map(close => close()))
    await stopPostgres(proc)
    await rm(dataDir, { recursive: true, force: true })
    const failure = results.find(result => result.status === 'rejected')
    if (failure?.status === 'rejected') throw failure.reason
  }
  try {
    await initdbCached({
      initdbBin: initdb,
      dataDir,
      user: 'test',
      args: ['-A', 'trust', '--no-sync', `--lc-messages=${locale}`],
      env: localeEnv,
    })

    let stderrTail = ''
    await new Promise<void>((resolve, reject) => {
      const command = postgresCommand(postgresBin, ['-D', dataDir, '-k', dataDir, '-F', '-p', String(port), '-c', 'listen_addresses=', '-c', 'dynamic_shared_memory_type=mmap'], localeEnv)
      proc = spawn(
        command.file,
        command.args,
        { stdio: ['ignore', 'ignore', 'pipe'], env: localeEnv },
      )
      const timer = setTimeout(() => {
        void stopPostgres(proc).then(
          () => reject(new Error('postgres did not become ready in time')), reject,
        )
      }, 30_000)
      proc.stderr?.on('data', (chunk: Buffer) => {
        const message = chunk.toString('utf-8')
        stderrTail = (stderrTail + message).slice(-2000)
        if (message.includes('database system is ready to accept connections')) {
          clearTimeout(timer)
          resolve()
        }
      })
      proc.on('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
      proc.on('exit', (code) => {
        if (code !== null && code !== 0) {
          clearTimeout(timer)
          reject(new Error(`postgres exited ${code}${stderrTail.trim() ? `\n${stderrTail.trim()}` : ''}`))
        }
      })
    })

    await waitForPg({ host: dataDir, port })

    // Without a time limit for idle connections the pool sets no timers, so the tests can move the clock.
    const pool = new pg.Pool({ host: dataDir, port, user: 'test', database: 'postgres', max: options.poolMax ?? 1, idleTimeoutMillis: 0 })
    closePools.push(trackPostgresPool(pool))
    const db = withTransactionIdentity(drizzle(pool, { schema: visitsSchema }))

    return {
      db: db as unknown as TransactionalDatabase<VisitsSchema>,
      stop,
    }
  } catch (error) {
    await stop()
    throw error
  }
}

/** Test helper — spins embedded PG and returns db + teardown. `poolMax` > 1 lets callers run truly concurrent queries. */
export async function makePgHarness(options: { poolMax?: number } = {}): Promise<{
  db: TransactionalDatabase<VisitsSchema>
  teardown: () => Promise<void>
}> {
  const { db, stop } = await startPg(options)
  return { db, teardown: stop }
}
