import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'
import type { PostgresTransaction } from './index.js'
import { lock } from './locking.js'

let pg: Awaited<ReturnType<typeof startNativeProofDatabase<Record<string, never>>>>
beforeAll(async () => {
  pg = await startNativeProofDatabase({}, async (db) => { await db.execute(sql`CREATE TABLE number (shop text NOT NULL, value integer NOT NULL)`) })
}, 120_000)
afterAll(async () => { await pg?.stop() }, 30_000)

it('gives out every number once when many ask at the same time', async () => {
  // Without the lock, two of them read the same highest number, because there is no row yet that they could lock.
  const next = (shop: string) => pg.db.transaction(async (tx: PostgresTransaction) => {
    await lock(tx, `number:${shop}`)
    await tx.execute(sql`INSERT INTO number SELECT ${shop}, coalesce(max(value), 0) + 1 FROM number WHERE shop = ${shop}`)
  })
  await Promise.all(Array.from({ length: 12 }, (_, n) => next(n % 2 ? 'a' : 'b')))
  const { rows } = await pg.pool.query('SELECT shop, array_agg(value ORDER BY value) AS numbers FROM number GROUP BY shop ORDER BY shop')
  expect(rows).toEqual([{ shop: 'a', numbers: [1, 2, 3, 4, 5, 6] }, { shop: 'b', numbers: [1, 2, 3, 4, 5, 6] }])
})
