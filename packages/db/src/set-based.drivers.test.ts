import { createServer, type AddressInfo, type Server } from 'node:net'
import { PGlite } from '@electric-sql/pglite'
import { neonConfig } from '@neondatabase/serverless'
import { exists, sql, type SQL } from 'drizzle-orm'
import { bigint, boolean, numeric, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import pg from 'pg'
import type { Sql } from 'postgres'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Querier, TransactionalDatabase } from './index.js'
import { neon } from './postgres/neon.js'
import { createNeonServerlessClient } from './postgres/neon-serverless.js'
import { createNodePgClient } from './postgres/node-pg.js'
import { anyOf, insertMany, tuplesIn, upsertMany, type ArrayElementType, type SetValue } from './set-based.js'

// The real client of each network driver, talking the wire protocol to an in-process PGlite. It shows what each client
// makes of a parameter and how it reports the rows written; it is not a test of a Postgres server.
const wire = pgTable('wire', {
  id: bigint('id', { mode: 'bigint' }).primaryKey(),
  name: text('name'),
  ok: boolean('ok'),
  at: timestamp('at', { withTimezone: true, mode: 'date' }),
  amount: numeric('amount'),
})
const schema = { wire }
const database = new PGlite()
let server: Server
let port: number

/** Feeds a client's bytes to PGlite one batch at a time: a batch ends at the startup packet, a Query, a Flush or a Sync. */
function session(reply: (bytes: Buffer) => void, end: () => void): (data: Uint8Array) => void {
  let pending = Buffer.alloc(0)
  let started = false
  let work = Promise.resolve()
  return (data) => {
    work = work.then(async () => {
      pending = Buffer.concat([pending, data])
      let sent = 0
      let at = 0
      while (true) {
        const header = started ? 1 : 0
        if (pending.length < at + header + 4) break
        const next = at + header + pending.readInt32BE(at + header)
        if (pending.length < next) break
        const kind = started ? String.fromCharCode(pending[at]!) : 'startup'
        started = true
        at = next
        if (kind === 'X') return end()
        if (['startup', 'Q', 'H', 'S'].includes(kind)) {
          reply(Buffer.from(await database.execProtocolRaw(new Uint8Array(pending.subarray(sent, at)))))
          sent = at
        }
      }
      pending = pending.subarray(sent)
    }).catch(end)
  }
}

/** The part of a WebSocket the Neon client uses. */
class LocalSocket {
  binaryType = 'arraybuffer'
  readyState = 0
  readonly #listeners: [string, (event: object) => void][] = []
  readonly #feed = session((bytes) => { this.#emit('message', { data: new Uint8Array(bytes).buffer }) }, () => { this.close() })
  constructor() {
    queueMicrotask(() => { this.readyState = 1; this.#emit('open', {}) })
  }
  addEventListener(name: string, listener: (event: object) => void): void { this.#listeners.push([name, listener]) }
  removeEventListener(): void {}
  send(data: Uint8Array): void { this.#feed(data) }
  close(): void {
    if (this.readyState === 3) return
    this.readyState = 3
    this.#emit('close', {})
  }
  #emit(name: string, event: object): void {
    for (const [wanted, listener] of this.#listeners) if (wanted === name) listener(event)
  }
}

beforeAll(async () => {
  await database.exec('create table wire (id bigint primary key, name text, ok boolean, at timestamptz, amount numeric)')
  server = createServer((socket) => {
    socket.on('data', session((bytes) => { socket.write(bytes) }, () => { socket.end() }))
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  port = (server.address() as AddressInfo).port
})
beforeEach(() => database.exec('truncate wire'))
afterEach(() => { vi.unstubAllGlobals() })
afterAll(async () => {
  await new Promise((resolve) => { server.close(resolve) })
  await database.close()
})

const at = new Date('2024-03-01T22:30:00.123Z')
const rows = [
  { id: 9007199254740993n, name: 'it\'s "a", \\b', ok: true, at, amount: '10.50' },
  { id: 2n, name: 'b', ok: false, at: new Date(0), amount: '3' },
]

async function exercise(db: Querier<typeof schema>): Promise<void> {
  expect(await insertMany(db, wire, rows)).toBe(2)
  expect(await upsertMany(db, wire, [{ ...rows[1]!, name: 'changed' }, { id: 3n, name: 'new' }, { id: 4n }], { target: wire.id, set: ['name'] })).toBe(3)
  const cases: [Parameters<typeof anyOf>[0], SetValue, ArrayElementType][] = [
    [wire.id, rows[0]!.id, 'bigint'],
    [wire.name, rows[0]!.name, 'text'],
    [wire.ok, true, 'boolean'],
    [wire.at, at, 'timestamptz'],
    [wire.amount, 10.5, 'numeric'],
  ]
  for (const [column, value, type] of cases) {
    expect(await db.select({ id: wire.id }).from(wire).where(anyOf(column, [value], type)), type).toEqual([{ id: rows[0]!.id }])
  }
  const pairs = tuplesIn([wire.id, wire.ok], [[rows[0]!.id, 2n], [true, true]], ['bigint', 'boolean'])
  expect(await db.select({ id: wire.id }).from(wire).where(pairs)).toEqual([{ id: rows[0]!.id }])
  expect(await db.select({ name: wire.name }).from(wire).where(anyOf(wire.id, [2n], 'bigint'))).toEqual([{ name: 'changed' }])
  expect(await db.execute<{ name: string }>(sql`SELECT name FROM wire WHERE id = 2`)).toStrictEqual([{ name: 'changed' }])
  // Two parameters a row: one statement as large as the default allows, and a small one.
  const bulk = Array.from({ length: 16_500 }, (_, index) => ({ id: BigInt(index + 10), name: 'bulk' }))
  expect(await insertMany(db, wire, bulk)).toBe(16_500)
}

/** The same calls through the package's transaction handle. */
async function exerciseTransaction(db: TransactionalDatabase<typeof schema>): Promise<void> {
  await database.exec('truncate wire')
  await db.transaction((tx) => exercise(tx))
}

/** Conditions with a parameter that the driver itself serializes. */
const binary = sql`${sql.param(Buffer.from([1, 2]))}::bytea = '\\x0102'::bytea`
const driverSerialized = [
  binary,
  sql`${sql.param(at)}::timestamptz = ${at.toISOString()}::timestamptz`,
  sql`${sql.param(['a', 'b'])}::text[] = array['a','b']`,
  sql`${sql.param({ list: [1, 2] })}::jsonb = '{"list":[1,2]}'::jsonb`,
]

/** A nested query passes its parameters on as they were given, in a transaction too. */
async function exerciseNested(db: TransactionalDatabase<typeof schema>, conditions: SQL[]): Promise<void> {
  const check = async (handle: Querier<typeof schema>) => {
    for (const [index, condition] of conditions.entries()) {
      const nested = handle.select({ id: wire.id }).from(wire).where(condition)
      expect(await handle.select({ id: wire.id }).from(wire).where(exists(nested)).limit(1), `condition ${index}`).toHaveLength(1)
    }
  }
  await check(db)
  await db.transaction(check)
}

describe('plain rows, set-based writes and conditions through each network driver', () => {
  it('node-postgres', async () => {
    const pool = new pg.Pool({ host: '127.0.0.1', port, user: 'postgres', database: 'postgres', max: 1 })
    const db = createNodePgClient({ pool, schema })
    try {
      await exercise(db)
      await exerciseTransaction(db)
      await exerciseNested(db, driverSerialized)
    } finally {
      await pool.end()
    }
  })

  it.each(['postgres', 'postgres-v4'])('postgres-js over the %s package', async (name) => {
    const driver: object = await import(name)
    vi.doMock('postgres', () => driver)
    vi.resetModules()
    const { createPostgresJsClient } = await import('./postgres/postgres-js.js')
    const db = createPostgresJsClient({ connectionString: `postgres://postgres@127.0.0.1:${port}/postgres?max=1`, schema })
    try {
      // Only version 4 has `batch`, so this shows which of the two is running.
      expect('batch' in (Reflect.get(db, '$client') as Sql)).toBe(name === 'postgres-v4')
      await exercise(db)
      await exerciseTransaction(db)
      await exerciseNested(db, [binary])
    } finally {
      await (Reflect.get(db, '$client') as Sql).end()
      vi.doUnmock('postgres')
    }
  })

  it('neon-serverless', async () => {
    const { webSocketConstructor, pipelineConnect, useSecureWebSocket } = neonConfig
    Object.assign(neonConfig, { webSocketConstructor: LocalSocket, pipelineConnect: false, useSecureWebSocket: false })
    const db = createNeonServerlessClient({ connectionString: 'postgresql://postgres:fixture@db.example.test/postgres', schema })
    try {
      await exercise(db)
      await exerciseTransaction(db)
      await exerciseNested(db, driverSerialized)
    } finally {
      await db.close()
      Object.assign(neonConfig, { webSocketConstructor, pipelineConnect, useSecureWebSocket })
    }
  })

  it('neon, with queries answered in the shape of its SQL endpoint', async () => {
    const { webSocketConstructor, pipelineConnect, useSecureWebSocket } = neonConfig
    Object.assign(neonConfig, { webSocketConstructor: LocalSocket, pipelineConnect: false, useSecureWebSocket: false })
    vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
      const { query, params } = JSON.parse(String(init.body)) as { query: string; params: unknown[] }
      // The endpoint answers with text; 20 is bigint, which PGlite would otherwise parse.
      const { rows, fields, command, rowCount } = await database.query(query, params, { rowMode: 'array', parsers: { 20: String } })
      return Response.json({ rows, fields, command, rowCount, rowAsArray: true })
    })
    try {
      const db = neon('postgresql://postgres:fixture@db.example.test/postgres', schema)
      await exercise(db)
      await exerciseTransaction(db)
    } finally {
      Object.assign(neonConfig, { webSocketConstructor, pipelineConnect, useSecureWebSocket })
    }
  })
})
