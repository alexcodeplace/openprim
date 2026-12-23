import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { appendEntry } from './append.js'
import { startPg } from './pg-harness.js'
import { countLedgerRows } from './test-fixture.js'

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
