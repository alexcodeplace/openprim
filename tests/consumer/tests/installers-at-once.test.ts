import type { TransactionalDatabase } from '@openprim/db'
import { pushSchema as pushCatalog } from '@openprim/commerce-catalog'
import { pushSchema as pushPromotions } from '@openprim/commerce-promotions'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { pushSchema as pushMetering } from '../../../packages/metering/src/index.js'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'

// A real Postgres with a connection for each server. PGlite has only one, so there nobody ever waits.
let pg: Awaited<ReturnType<typeof startNativeProofDatabase<Record<string, never>>>>
beforeAll(async () => { pg = await startNativeProofDatabase({}, async () => {}) }, 120_000)
afterAll(async () => { await pg?.stop() }, 30_000)
beforeEach(async () => { await pg.pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public') })

type Client = Pick<TransactionalDatabase, 'execute'>
const installers = [pushCatalog, pushPromotions, pushMetering] as unknown as ((db: Client) => Promise<void>)[]
const start = async (db: Client) => { for (const install of installers) await install(db) }

/** What the blocks of the installers make, beside the tables. */
async function expectEverything() {
  const { rows } = await pg.pool.query(`SELECT conname AS name FROM pg_constraint
      WHERE conname IN ('variant_status_chk', 'promo_max_discount_amount_chk', 'promo_max_order_amount_chk')
    UNION ALL SELECT tgname FROM pg_trigger WHERE NOT tgisinternal ORDER BY name`)
  expect(rows.map(({ name }: { name: string }) => name)).toEqual([
    'metering_usage_event_append_only', 'metering_usage_event_append_only_truncate', 'promo_max_discount_amount_chk', 'promo_max_order_amount_chk', 'variant_status_chk',
  ])
}

it('several servers start at the same moment, and later once more', async () => {
  for (let time = 1; time <= 2; time++) {
    await Promise.all(Array.from({ length: 4 }, () => start(pg.db)))
    await expectEverything()
  }
}, 60_000)

it('several servers start at the same moment, each in a transaction of its own', async () => {
  await Promise.all(Array.from({ length: 3 }, () => pg.db.transaction((tx) => start(tx))))
  await expectEverything()
}, 60_000)

it('a server waits while another one creates tables', async () => {
  const other = await pg.pool.connect()
  try {
    await other.query('BEGIN')
    // The same lock as in `createInTurn`.
    await other.query('SELECT pg_advisory_xact_lock(8030029660608948589)')
    let done = false
    const starting = start(pg.db).then(() => { done = true })
    await expect.poll(async () => (await pg.pool.query("SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted")).rowCount, { timeout: 10_000 }).toBe(1)
    expect(done).toBe(false)
    await other.query('COMMIT')
    await starting
  } finally {
    // Also when something above went wrong, so that nobody waits for ever.
    await other.query('ROLLBACK')
    other.release()
  }
  await expectEverything()
}, 60_000)
