import type { Database } from '@openprim/db'
import { entityKind, eq } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { appendEntry, dbLedger } from './append.js'
import { isLedgerIsolationError, LedgerTransactionError } from './errors.js'
import { ledgerEntries, type LedgerSchema } from './schema.js'
import {
  countLedgerRows,
  createTestDb,
  ledgerRowForKey,
} from './test-fixture.js'

describe('appendEntry', () => {
  it('first append inserts and returns inserted:true', async () => {
    const db = await createTestDb()

    const result = await db.transaction((tx) =>
      appendEntry(tx, {
        key: 'grant-1',
        delta: 100n,
        reason: 'grant',
        ref: { source: 'test' },
      }),
    )

    expect(result).toEqual({ inserted: true, id: expect.any(String) })
    expect(await countLedgerRows(db)).toBe(1)
    expect(await ledgerRowForKey(db, 'grant-1')).toEqual({ delta: 100n })
  })

  it('same key again returns inserted:false with no second row', async () => {
    const db = await createTestDb()
    const input = { key: 'grant-2', delta: 50n, reason: 'grant' as const }

    await db.transaction((tx) => appendEntry(tx, input))
    const second = await db.transaction((tx) => appendEntry(tx, input))

    expect(second).toEqual({ inserted: false, id: null })
    expect(await countLedgerRows(db)).toBe(1)
  })

  it('says what is saved under a key that is taken, when asked', async () => {
    const db = await createTestDb()
    const input = { key: 'charge:1', delta: 50n, reason: 'payment', ref: { payment: 'pi_1' } }
    expect(await appendEntry(db, { ...input, returnExisting: true })).toEqual({ inserted: true, id: expect.any(String) })
    expect(await appendEntry(db, { ...input, ref: { payment: 'pi_2' }, returnExisting: true })).toEqual({ inserted: false, id: null, existing: { payment: 'pi_1' } })
    expect(await appendEntry(db, input)).toEqual({ inserted: false, id: null })
    expect(await countLedgerRows(db)).toBe(1)
  })

  it('concurrent double-append of the same key yields exactly one row', async () => {
    const db = await createTestDb()
    const input = { key: 'race-1', delta: 25n, reason: 'grant' as const }

    const [first, second] = await Promise.all([
      db.transaction((tx) => appendEntry(tx, input)),
      db.transaction((tx) => appendEntry(tx, input)),
    ])

    const insertedCount = [first.inserted, second.inserted].filter(Boolean).length
    expect(insertedCount).toBe(1)
    expect(await countLedgerRows(db)).toBe(1)
  })

  it('returns the inserted row id, matching the persisted entry', async () => {
    const db = await createTestDb()
    const result = await db.transaction((tx) =>
      appendEntry(tx, { key: 'grant-id', delta: 100n, reason: 'grant' }),
    )
    expect(result.inserted).toBe(true)
    expect(result.id).toMatch(/^[0-9a-f-]{36}$/) // uuid
    const [row] = await db
      .select({ id: ledgerEntries.id })
      .from(ledgerEntries)
      .where(eq(ledgerEntries.idempotencyKey, 'grant-id'))
    expect(row).toBeDefined()
    expect(result.id).toBe(row?.id)
  })

  it('persists the entry currency when provided', async () => {
    const db = await createTestDb()

    await db.transaction((tx) =>
      appendEntry(tx, { key: 'grant-currency', delta: 10n, currency: 'USD', reason: 'grant' }),
    )

    const [row] = await db
      .select({ currency: ledgerEntries.currency })
      .from(ledgerEntries)
      .where(eq(ledgerEntries.idempotencyKey, 'grant-currency'))
      .limit(1)

    expect(row?.currency).toBe('USD')
  })

  describe('with sameAs', () => {
    const refund = { key: 'refund:charge:re_1', delta: -60n, currency: 'USD', reason: 'refund' }
    const search = { start: 'refund:', end: ':re_1' }

    it('saves an entry that is under none of its keys', async () => {
      const db = await createTestDb()
      const result = await appendEntry(db, { ...refund, sameAs: { id: 're_1', keys: ['refund:pi_1:re_1'], search } })
      expect(result).toEqual({ inserted: true, id: expect.any(String) })
      expect(await ledgerRowForKey(db, refund.key)).toEqual({ delta: -60n })
    })

    it('saves nothing when the entry is under another key, and finds one it was not told', async () => {
      const db = await createTestDb()
      await appendEntry(db, { ...refund, key: 'refund:pi_1:re_1' })
      const nothing = { inserted: false, id: null }

      expect(await appendEntry(db, { ...refund, sameAs: { id: 're_1', keys: ['refund:pi_1:re_1'] } })).toEqual(nothing)
      expect(await appendEntry(db, { ...refund, sameAs: { id: 're_1', keys: [], search } })).toEqual(nothing)
      expect(await db.transaction((tx) => appendEntry(tx, { ...refund, sameAs: { id: 're_1', keys: [], search } }))).toEqual(nothing)
      expect(await countLedgerRows(db)).toBe(1)
    })

    it('finds an entry that has one of the other amounts', async () => {
      const db = await createTestDb()
      await appendEntry(db, { ...refund, key: 'refund:pi_1:re_1', delta: -6000n })
      const sameAs = { id: 're_1', keys: ['refund:pi_1:re_1'] }
      expect((await appendEntry(db, { ...refund, sameAs: { ...sameAs, otherDeltas: [-6000n] } })).inserted).toBe(false)
      expect((await appendEntry(db, { ...refund, sameAs: { ...sameAs, otherDeltas: [-600n] } })).inserted).toBe(true)
    })

    it('takes no other entry for it', async () => {
      const db = await createTestDb()
      for (const key of ['refund:pi_1:re_11', 'refund:pi_1:xre_1', 'refund:pi_1:re%1', 'charge:pi_1:re_1', 're_1']) {
        await appendEntry(db, { ...refund, key })
      }
      await appendEntry(db, { ...refund, key: 'refund:pi_1:re_1', delta: -59n })

      const { inserted } = await appendEntry(db, { ...refund, sameAs: { id: 're_1', keys: ['refund:pi_1:re_1'], search } })
      expect(inserted).toBe(true)
    })

    it.each(['repeatable read', 'serializable'] as const)('saves only the new entry in a transaction at %s', async (isolationLevel) => {
      const db = await createTestDb()
      const other = { ...refund, key: 'refund:pi_2:re_2' }
      await db.transaction(async (tx) => {
        const keys = ['refund:pi_1:re_1', 'refund:request']
        expect((await appendEntry(tx, { ...refund, sameAs: { id: 're_1', keys } })).inserted).toBe(true)
        expect((await appendEntry(tx, { ...refund, key: keys[0]!, sameAs: { id: 're_1', keys: [refund.key] } })).inserted).toBe(false)
        await appendEntry(tx, other)
      }, { isolationLevel })
      expect(await countLedgerRows(db)).toBe(2)
      expect(await ledgerRowForKey(db, refund.key)).toEqual({ delta: -60n })
    })

    it.each(['repeatable read', 'serializable'] as const)('refuses at %s when a key is missing and it finds nothing', async (isolationLevel) => {
      const db = await createTestDb()
      const book = () => db.transaction((tx) => appendEntry(tx, { ...refund, sameAs: { id: 're_1', keys: [], search } }), { isolationLevel })
      const error: unknown = await book().catch((reason: unknown) => reason)
      expect(isLedgerIsolationError(error)).toBe(true)
      expect(await countLedgerRows(db)).toBe(0)

      await appendEntry(db, { ...refund, key: 'refund:pi_1:re_1' })
      expect(await book()).toEqual({ inserted: false, id: null })
    })

    it('saves which entry it is, and takes no other one for it', async () => {
      const db = await createTestDb()
      const request = 'refund:request'
      await appendEntry(db, { ...refund, key: request, ref: { order: 1 }, sameAs: { id: 're_1', keys: ['refund:pi_1:re_1'] } })
      expect(await db.select({ ref: ledgerEntries.ref }).from(ledgerEntries)).toEqual([{ ref: { order: 1, sameAs: 're_1' } }])

      expect((await appendEntry(db, { ...refund, sameAs: { id: 're_1', keys: [request] } })).inserted).toBe(false)
      expect((await appendEntry(db, { ...refund, key: 'refund:charge:re_2', sameAs: { id: 're_2', keys: [request] } })).inserted).toBe(true)
      expect(await countLedgerRows(db)).toBe(2)
    })

    it.each(['read committed', 'repeatable read', 'serializable'] as const)('takes an entry for another one at %s when it was saved too early', async (isolationLevel) => {
      const db = await createTestDb()
      const book = (key: string, since: Date) =>
        db.transaction((tx) => appendEntry(tx, { ...refund, key, sameAs: { id: 're_1', keys: ['refund:month'], since } }), { isolationLevel })
      await appendEntry(db, { ...refund, key: 'refund:month' })
      expect((await book('refund:a', new Date(Date.now() - 60_000))).inserted).toBe(false)
      expect((await book('refund:b', new Date(Date.now() + 60_000))).inserted).toBe(true)
      expect(await countLedgerRows(db)).toBe(2)
    })

    it('undoes the entry with the transaction it is part of', async () => {
      const db = await createTestDb()
      await expect(db.transaction(async (tx) => {
        await appendEntry(tx, { ...refund, sameAs: { id: 're_1', keys: [], search } })
        throw new Error('undo')
      })).rejects.toThrow('undo')
      expect(await countLedgerRows(db)).toBe(0)
    })
  })

  it('refuses a client that cannot do transactions, before anything is saved or paid', async () => {
    // Drizzle's own client for Neon over HTTP: it has the method, and it only throws.
    class NeonHttp {
      static readonly [entityKind] = 'NeonHttpDatabase'
      insert = vi.fn()
      select = vi.fn()
      transaction = vi.fn(() => { throw new Error('No transactions support in neon-http driver') })
    }
    const http = new NeonHttp()
    const db = http as unknown as Database<LedgerSchema>
    expect(() => dbLedger(db)).toThrow(LedgerTransactionError)
    await expect(appendEntry(db, { key: 'payment', delta: 100n, reason: 'charge' })).rejects.toThrow(LedgerTransactionError)
    await expect(appendEntry(db, { key: 'refund', delta: -100n, reason: 'refund', sameAs: { id: 're_1', keys: [] } })).rejects.toThrow(LedgerTransactionError)
    for (const query of [http.insert, http.select, http.transaction]) expect(query).not.toHaveBeenCalled()
  })

  it('different key appends a new row', async () => {
    const db = await createTestDb()

    await db.transaction((tx) =>
      appendEntry(tx, { key: 'a', delta: 10n, reason: 'grant' }),
    )
    await db.transaction((tx) =>
      appendEntry(tx, { key: 'b', delta: 20n, reason: 'grant' }),
    )

    expect(await countLedgerRows(db)).toBe(2)
  })
})
