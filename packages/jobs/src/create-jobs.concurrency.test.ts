import type { StandardSchemaV1 } from '@standard-schema/spec'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'
import { createJobs, jobsSchema, jobsTable, pushSchema } from './index.js'
import { insertOutboxRow, outboxSchema, outboxTable, pushSchema as pushOutbox } from './outbox.js'

// Several servers on a real PostgreSQL, each on connections of its own.
const schema = { ...jobsSchema, ...outboxSchema }
let pg: Awaited<ReturnType<typeof startNativeProofDatabase<typeof schema>>>
beforeAll(async () => {
  pg = await startNativeProofDatabase(schema, async (db) => { await pushSchema(db); await pushOutbox(db) })
}, 120_000)
beforeEach(async () => { await pg.db.execute(sql`TRUNCATE jobs, outbox`) })
afterAll(async () => { await pg?.stop() }, 30_000)

const number: StandardSchemaV1<number> = { '~standard': { version: 1, vendor: 'test', validate: (value) => ({ value: value as number }) } }

it('runs every job once when several servers run them at the same time', async () => {
  const ran: number[] = []
  const servers = Array.from({ length: 4 }, () => createJobs({
    db: pg.db, outbox: true,
    handlers: { count: { schema: number, run: async (n) => { ran.push(n); await pg.pool.query('SELECT pg_sleep(0.002)') } } },
  }))
  const numbers = Array.from({ length: 60 }, (_, n) => n)
  for (const n of numbers) {
    if (n % 2) await servers[0]!.add(pg.db, 'count', n)
    else await insertOutboxRow(pg.db, { aggregateType: 'test', aggregateId: 'test', eventType: 'count', payload: n })
  }
  let done = 0
  // A run ends when all that is left is with another server, so ask until the table says that nothing waits.
  while (done < numbers.length) {
    const runs = await Promise.all(servers.map((jobs) => jobs.run()))
    done += runs.reduce((sum, each) => sum + each.done, 0)
    expect(runs.every(({ failed }) => failed === 0)).toBe(true)
  }
  expect(ran.sort((a, b) => a - b)).toEqual(numbers)
  expect((await pg.db.select().from(jobsTable)).every(({ status, attempts }) => status === 'completed' && attempts === 1)).toBe(true)
  expect((await pg.db.select().from(outboxTable)).every(({ processedAt }) => processedAt !== null)).toBe(true)
})

it('does not start a job that somebody takes back at the same moment', async () => {
  for (let round = 0; round < 20; round++) {
    let ran = false
    const jobs = createJobs({ db: pg.db, handlers: { count: { schema: number, run: () => { ran = true } } } })
    const id = await jobs.add(pg.db, 'count', round)
    const [cancelled] = await Promise.all([jobs.cancel(pg.db, id), jobs.run()])
    expect(ran).toBe(!cancelled)
  }
})
