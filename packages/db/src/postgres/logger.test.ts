import { sql } from 'drizzle-orm'
import { integer, pgTable, text } from 'drizzle-orm/pg-core'
import type { Pool } from 'pg'
import { afterEach, expect, it, vi } from 'vitest'
import { countQueries, createQueryCounter } from '../testing.js'
import { neon } from './neon.js'
import { createOwnedNeonLifecycle } from './neon-owned-lifecycle.js'
import { createNeonServerlessClient } from './neon-serverless.js'
import { createNodePgClient } from './node-pg.js'
import { createPostgresJsClient } from './postgres-js.js'

const mocks = vi.hoisted(() => ({ postgres: vi.fn() }))
vi.mock('postgres', () => ({ default: mocks.postgres }))
vi.mock('./neon-owned-lifecycle.js', { spy: true })

const probe = pgTable('probe', { id: integer('id') })
const connectionString = 'postgresql://fixture:fixture@fixture.invalid/db'

afterEach(() => { vi.unstubAllGlobals() })

it('reports BEGIN, savepoints and COMMIT of a node-postgres transaction', async () => {
  const pool = { query: async () => ({ rows: [] }), connect: async () => pool, end: async () => undefined, release: () => undefined }
  const counter = createQueryCounter()
  const db = createNodePgClient({ pool: pool as unknown as Pool, schema: {}, logger: counter })
  const counted = await countQueries(counter, () => db.transaction(async (tx) => {
    await tx.transaction(async (inner) => { await inner.execute(sql`select 1`) })
  }))
  expect(counted.statements).toEqual(['begin', 'savepoint sp1', 'select 1', 'release savepoint sp1', 'commit'])
})

it('reports BEGIN and COMMIT of a Neon serverless transaction', async () => {
  const counter = createQueryCounter()
  const db = createNeonServerlessClient({ connectionString, logger: counter })
  const client = { query: async () => ({ rows: [] }), release: () => undefined }
  Object.assign(db.$client, { connect: async () => client })
  const counted = await countQueries(counter, () => db.transaction(async (tx) => { await tx.execute(sql`select 1`) }))
  expect(counted.statements.map((statement) => statement.trim())).toEqual(['begin', 'select 1', 'commit'])
  await db.close()
})

it('hands the logger to the owned transactions of a bounded Neon serverless client', async () => {
  const counter = createQueryCounter()
  const db = createNeonServerlessClient({ connectionString, poolConfig: {}, logger: counter })
  expect(vi.mocked(createOwnedNeonLifecycle).mock.lastCall?.[3]).toBe(counter)
  await db.terminate()
})

it('reports only the statements inside a postgres-js transaction', async () => {
  const client = {
    options: { parsers: {}, serializers: {} },
    unsafe: async () => [],
    begin: async <T>(work: (inner: unknown) => Promise<T>) => work(client),
    savepoint: async <T>(work: (inner: unknown) => Promise<T>) => work(client),
  }
  mocks.postgres.mockReturnValue(client)
  const counter = createQueryCounter()
  const db = createPostgresJsClient({ connectionString, logger: counter })
  const counted = await countQueries(counter, () => db.transaction(async (tx) => {
    await tx.transaction(async (inner) => { await inner.execute(sql`select 1`) })
  }))
  expect(counted.statements).toEqual(['select 1'])
})

it('logs the values a batch over HTTP sends, also those of a default function', async () => {
  const sent: unknown[] = []
  vi.stubGlobal('fetch', async (_url: unknown, init: { body: string }) => {
    sent.push(...(JSON.parse(init.body) as { queries: { params: unknown[] }[] }).queries.map((query) => query.params))
    return new Response(JSON.stringify({ results: [{ fields: [], rows: [], rowCount: 1, command: 'INSERT' }] }))
  })
  let made = 0
  const generated = pgTable('generated', { id: text('id').$defaultFn(() => `id-${++made}`), name: text('name') })
  const logger = { logQuery: vi.fn() }
  const db = neon(connectionString, undefined, { logger })
  await db.batch([db.insert(generated).values({ name: 'a' })])
  expect(sent).toEqual([['id-1', 'a']])
  expect(logger.logQuery.mock.calls.map(([, params]) => params)).toEqual(sent)
  expect(made).toBe(1)
})

it('reports a query over HTTP, and a batch as one query', async () => {
  const answer = { fields: [], rows: [], rowCount: 0, command: 'SELECT' }
  const transport = vi.fn(async (_url: unknown, init: { body: string }) =>
    new Response(JSON.stringify('queries' in JSON.parse(init.body) ? { results: [answer, answer] } : answer)))
  vi.stubGlobal('fetch', transport)
  const logger = { logQuery: vi.fn() }
  const db = neon(connectionString, undefined, { logger })
  await db.execute(sql`select 1`)
  const results = await db.batch([
    db.select().from(probe).where(sql`${probe.id} = ${7}`),
    db.execute(sql`select ${8}::int`),
  ])
  expect(transport).toHaveBeenCalledTimes(2)
  expect(results).toHaveLength(2)
  expect(logger.logQuery.mock.calls).toEqual([
    ['select 1', []],
    ['select "id" from "probe" where "probe"."id" = $1;\nselect $1::int', [7, 8]],
  ])
  // An invalid item rejects, as it does without a logger, instead of throwing at the call.
  const invalid = db.batch([{} as never])
  await expect(invalid).rejects.toThrow(TypeError)
})
