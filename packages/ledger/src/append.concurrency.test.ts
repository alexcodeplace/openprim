import { withTransactionIdentity } from '@openprim/db'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import postgres from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { appendEntry, dbLedger } from './append.js'
import { isLedgerIsolationError } from './errors.js'
import { startPg } from './pg-harness.js'
import { countLedgerRows, testSchema } from './test-fixture.js'

let pg: Awaited<ReturnType<typeof startPg>>
beforeAll(async () => { pg = await startPg() })
afterAll(async () => { await pg?.stop() })
beforeEach(async () => { await pg.pool.query('TRUNCATE ledger_entries CASCADE') })

const keys = ['refund:charge:re_1', 'refund:pi_1:re_1']
const entry = (key: string) => ({ key, delta: -60n, currency: 'USD', reason: 'refund', sameAs: { id: 're_1', keys: keys.filter((other) => other !== key) } })

const untilOneWaits = () => vi.waitFor(async () => {
  const waiting = await pg.pool.query("SELECT pid FROM pg_stat_activity WHERE wait_event_type = 'Lock'")
  expect(waiting.rows).toHaveLength(1)
}, { timeout: 30_000 })

describe('dbLedger', () => {
  it('books in the transaction that it gets, and a second caller waits for it and books nothing', async () => {
    let commit!: () => void
    const held = new Promise<void>((resolve) => { commit = resolve })
    let saved!: () => void
    const inside = new Promise<void>((resolve) => { saved = resolve })
    const one = pg.db.transaction(async (tx) => {
      const result = await dbLedger(tx).append(entry(keys[0]!))
      saved()
      await held
      return result
    })
    await inside
    expect(await countLedgerRows(pg.db)).toBe(0)
    const two = dbLedger(pg.db).append(entry(keys[1]!))
    await untilOneWaits()
    commit()
    expect([(await one).inserted, (await two).inserted, await countLedgerRows(pg.db)]).toEqual([true, false, 1])
  })

  it('forgets what it booked in a transaction that is undone', async () => {
    await expect(pg.db.transaction(async (tx) => {
      await dbLedger(tx).append(entry(keys[0]!))
      throw new Error('undo')
    })).rejects.toThrow('undo')
    expect(await countLedgerRows(pg.db)).toBe(0)
    expect(await dbLedger(pg.db).append(entry(keys[0]!))).toMatchObject({ inserted: true })
  })
})

describe('one entry that two callers save under different keys at the same time', () => {
  it.each([keys, [...keys].reverse()])('is saved once when %s comes before %s', async (first, second) => {
    let commit!: () => void
    const held = new Promise<void>((resolve) => { commit = resolve })
    let saved!: () => void
    const inside = new Promise<void>((resolve) => { saved = resolve })
    const one = pg.db.transaction(async (tx) => {
      const result = await appendEntry(tx, entry(first!))
      saved()
      await held
      return result
    })
    await inside
    const two = appendEntry(pg.db, entry(second!))
    await untilOneWaits()
    commit()

    expect((await one).inserted).toBe(true)
    expect(await two).toEqual({ inserted: false, id: null })
    expect(await countLedgerRows(pg.db)).toBe(1)
  })

  it('is saved by the second caller when the first one is undone', async () => {
    let undo!: () => void
    const held = new Promise<void>((_, reject) => { undo = () => reject(new Error('undo')) })
    let saved!: () => void
    const inside = new Promise<void>((resolve) => { saved = resolve })
    const one = pg.db.transaction(async (tx) => {
      await appendEntry(tx, entry(keys[0]!))
      saved()
      await held
    })
    await inside
    const two = appendEntry(pg.db, entry(keys[1]!))
    await untilOneWaits()
    undo()

    await expect(one).rejects.toThrow('undo')
    expect((await two).inserted).toBe(true)
    expect(await countLedgerRows(pg.db)).toBe(1)
  })

  it('is saved once by many callers', async () => {
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => appendEntry(pg.db, entry(keys[i % 2]!))))
    expect(results.filter(({ inserted }) => inserted)).toHaveLength(1)
    expect(await countLedgerRows(pg.db)).toBe(1)
  })
})

/** The code of Postgres, which Drizzle puts in the cause of its own error. */
const codeOf = (error: unknown): unknown => {
  const { code, cause } = error as { code?: unknown; cause?: unknown }
  return code ?? (cause && codeOf(cause))
}

describe('an entry that was saved after the transaction began', () => {
  const book = (isolationLevel: 'read committed' | 'repeatable read' | 'serializable', input: Parameters<typeof appendEntry>[1]) =>
    pg.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT count(*) FROM ledger_entries`) // from here on, a higher level sees the ledger as it is now
      await appendEntry(pg.db, entry(keys[0]!))
      return appendEntry(tx, input)
    }, { isolationLevel })
  const unknownKey = { ...entry(keys[1]!), sameAs: { id: 're_1', keys: [], search: { start: 'refund:', end: ':re_1' } } }

  it('is found at read committed', async () => {
    expect((await book('read committed', entry(keys[1]!))).inserted).toBe(false)
    await pg.pool.query('TRUNCATE ledger_entries CASCADE')
    expect((await book('read committed', unknownKey)).inserted).toBe(false)
    expect(await countLedgerRows(pg.db)).toBe(1)
  })

  describe.each(['repeatable read', 'serializable'] as const)('at %s', (level) => {
    const dated = { ...entry(keys[1]!), sameAs: { id: 're_1', keys: [keys[0]!], since: new Date(Date.now() - 60_000) } }
    it.each([['the same key', entry(keys[0]!)], ['another key', entry(keys[1]!)], ['another key and a date', dated], ['no sameAs', { ...entry(keys[0]!), sameAs: undefined }]])('ends in a serialization error with %s, and a new try finds it', async (_name, { sameAs, ...input }) => {
      const again = { ...input, ...(sameAs ? { sameAs } : {}) }
      expect(await book(level, again).then(() => 'no error', codeOf)).toBe('40001')
      expect(await countLedgerRows(pg.db)).toBe(1)

      expect((await pg.db.transaction((tx) => appendEntry(tx, again), { isolationLevel: level })).inserted).toBe(false)
      expect(await countLedgerRows(pg.db)).toBe(1)
    })

    it('is refused when a key is missing', async () => {
      expect(await book(level, unknownKey).then(() => false, isLedgerIsolationError)).toBe(true)
      expect(await countLedgerRows(pg.db)).toBe(1)
    })
  })

  it('is found by a caller without a transaction, also when the database uses serializable by default', async () => {
    const pool = new postgres.Pool({ ...pg.pool.options, options: '-c default_transaction_isolation=serializable' })
    try {
      const strict = withTransactionIdentity(drizzle(pool, { schema: testSchema })) as unknown as typeof pg.db
      await Promise.all(Array.from({ length: 10 }, (_, i) => appendEntry(strict, entry(keys[i % 2]!))))
      expect(await countLedgerRows(pg.db)).toBe(1)
    } finally {
      await pool.end()
    }
  })
})
