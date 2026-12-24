import { PGlite } from '@electric-sql/pglite'
import { sql, type SQL } from 'drizzle-orm'
import { drizzle as drizzleNeonHttp } from 'drizzle-orm/neon-http'
import { drizzle } from 'drizzle-orm/pglite'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { fromDrizzle, withTransactionIdentity } from './index.js'
import { neon } from './postgres/neon.js'
import { createPgliteClient } from './postgres/pglite.js'

const url = 'postgresql://fixture:fixture@fixture.invalid/db'
const one = sql`SELECT 1 AS one`

describe.each([
  ['the client for PGlite', () => { const db = createPgliteClient(); return { db, stop: () => db.$client.close() } }],
  ['fromDrizzle', () => { const client = new PGlite(); return { db: fromDrizzle(drizzle(client)), stop: () => client.close() } }],
  ['a client of your own that you branded', () => { const client = new PGlite(); return { db: withTransactionIdentity(drizzle(client)), stop: () => client.close() } }],
] as const)('execute of %s', (_name, open) => {
  let opened: ReturnType<typeof open>
  const run = (query: SQL | string) => opened.db.execute<{ id: number }>(query)
  beforeAll(async () => {
    opened = open()
    await run('CREATE TABLE cups (id integer PRIMARY KEY)')
  })
  afterAll(() => opened.stop())

  it('gives a plain list of rows, also for a text, and says with RETURNING what has changed', async () => {
    expect(await run('SELECT 1 AS id')).toStrictEqual([{ id: 1 }])
    expect(await run(sql`INSERT INTO cups VALUES (1), (2) RETURNING id`)).toStrictEqual([{ id: 1 }, { id: 2 }])
    expect((await run(sql`UPDATE cups SET id = id + 10 WHERE id > 1 RETURNING id`)).map(({ id }) => id)).toEqual([12])
    expect(await run(sql`DELETE FROM cups`)).toStrictEqual([])
  })

  it('gives the same in a transaction, and passes an error on', async () => {
    await (opened.db as ReturnType<typeof createPgliteClient>).transaction(async (tx) => {
      expect(await tx.execute(one)).toStrictEqual([{ one: 1 }])
      await tx.transaction(async (inner) => { expect(await inner.execute(one)).toStrictEqual([{ one: 1 }]) })
    })
    await expect(run('SELECT * FROM nothing')).rejects.toMatchObject({ cause: { code: '42P01' } })
  })

  it('runs only when it is awaited, as with Drizzle', async () => {
    const waiting = run('INSERT INTO cups VALUES (7)')
    expect(await run('SELECT id FROM cups')).toEqual([])
    await waiting
    expect(await run('DELETE FROM cups RETURNING id')).toEqual([{ id: 7 }])
  })
})

it('leaves the list of postgres-js behind, which also knows the command', async () => {
  class Result extends Array<unknown> { command = 'SELECT' }
  const db = withTransactionIdentity({ execute: async () => Result.from([{ one: 1 }]), transaction: async () => undefined })
  const rows = await db.execute(one)
  expect(rows).toStrictEqual([{ one: 1 }])
  expect(rows).not.toHaveProperty('command')
})

describe('execute over HTTP', () => {
  const answer = { fields: [{ name: 'one', dataTypeID: 23 }], rows: [['1']], rowCount: 1, command: 'SELECT' }
  afterEach(() => { vi.unstubAllGlobals() })

  it('gives plain rows, on its own and in a batch', async () => {
    vi.stubGlobal('fetch', async (_url: unknown, init: { body: string }) =>
      new Response(JSON.stringify('queries' in JSON.parse(init.body) ? { results: [answer, answer] } : answer)))
    for (const db of [neon(url), neon(url, undefined, { logger: { logQuery: () => undefined } })]) {
      expect(await db.execute(one)).toStrictEqual([{ one: 1 }])
      expect(await db.batch([db.execute(one), db.execute<{ one: number }>(one)])).toStrictEqual([[{ one: 1 }], [{ one: 1 }]])
    }
    expect(await fromDrizzle(drizzleNeonHttp(url)).execute(one)).toStrictEqual([{ one: 1 }])
  })
})
