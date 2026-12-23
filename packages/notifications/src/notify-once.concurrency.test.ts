import { and, eq, lt } from 'drizzle-orm'
import { boolean, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'
import { notify, type ChannelResult, type DedupStore, type NotifyEvent } from './index.js'

// The table and the store of the README, on a real PostgreSQL with a pool of connections.
const sends = pgTable('notification_sends', {
  key: text('key').primaryKey(),
  sent: boolean('sent').notNull().default(false),
  claimedUntil: timestamp('claimed_until', { withTimezone: true }).notNull(),
})

const schema = { sends }
type Harness = Awaited<ReturnType<typeof startNativeProofDatabase<typeof schema>>>
let pg: Harness
beforeAll(async () => {
  pg = await startNativeProofDatabase(schema, async () => {})
  await pg.pool.query('CREATE TABLE notification_sends (key text PRIMARY KEY, sent boolean NOT NULL DEFAULT false, claimed_until timestamptz NOT NULL)')
}, 120_000)
afterAll(async () => { await pg?.stop() }, 30_000)
beforeEach(async () => { await pg.db.delete(sends) })

const dedup: DedupStore = {
  async seen(key) {
    return (await pg.db.select().from(sends).where(and(eq(sends.key, key), eq(sends.sent, true)))).length > 0
  },
  async claim(key, seconds) {
    const claimedUntil = new Date(Date.now() + seconds * 1000)
    const claimed = await pg.db.insert(sends).values({ key, claimedUntil }).onConflictDoUpdate({
      target: sends.key,
      set: { claimedUntil },
      setWhere: and(eq(sends.sent, false), lt(sends.claimedUntil, new Date())),
    }).returning()
    return claimed.length > 0
  },
  async mark(key) {
    await pg.db.insert(sends).values({ key, sent: true, claimedUntil: new Date() })
      .onConflictDoUpdate({ target: sends.key, set: { sent: true } })
  },
  async release(key) {
    await pg.db.delete(sends).where(and(eq(sends.key, key), eq(sends.sent, false)))
  },
}

const event: NotifyEvent = { id: 'order-7', type: 'order.shipped', userId: 'ann', template: { body: 'On its way' }, data: {}, recipients: { email: 'ann@example.com' } }
const run = (send: () => Promise<ChannelResult>) =>
  notify(event, { adapters: [{ channel: 'email', send }], preferences: { getEnabledChannels: async () => ['email'] }, dedup })
const sent = { channel: 'email', status: 'sent', id: 'e1' }

it('sends an event once while the first call is still sending it', async () => {
  let finish!: (result: ChannelResult) => void
  const slow = vi.fn(() => new Promise<ChannelResult>((resolve) => { finish = resolve }))
  const quick = vi.fn(async (): Promise<ChannelResult> => ({ ok: true, id: 'e2' }))
  const first = run(slow)
  await vi.waitFor(() => expect(slow).toHaveBeenCalled())
  const second = await run(quick)
  finish({ ok: true, id: 'e1' })
  expect(await first).toEqual([sent])
  expect(quick).not.toHaveBeenCalled()
  expect(second[0]).toMatchObject({ status: 'failed', error: { code: 'in_progress', retryable: true } })
  expect(await run(quick)).toEqual([{ channel: 'email', status: 'deduped' }])
  expect(quick).not.toHaveBeenCalled()
})

it('sends it once when several calls arrive together, each on its own connection', async () => {
  for (let round = 0; round < 10; round++) {
    await pg.db.delete(sends)
    const send = vi.fn(async (): Promise<ChannelResult> => ({ ok: true, id: 'e1' }))
    const results = (await Promise.all(Array.from({ length: 5 }, () => run(send)))).flat()
    expect(send).toHaveBeenCalledOnce()
    expect(results.filter(({ status }) => status === 'sent')).toEqual([sent])
  }
})

it('sends it again after a failure, and after a process died while it was sending', async () => {
  expect((await run(async () => ({ ok: false, error: { message: 'mailbox full' } })))[0]).toMatchObject({ status: 'failed' })
  expect(await pg.db.select().from(sends)).toEqual([])
  await pg.db.insert(sends).values({ key: 'order-7:email:ann@example.com', claimedUntil: new Date(Date.now() - 1000) })
  expect(await run(async () => ({ ok: true, id: 'e1' }))).toEqual([sent])
})
