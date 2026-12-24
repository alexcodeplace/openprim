import { PGlite } from '@electric-sql/pglite'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { describe, it, expect, vi } from 'vitest'
import { fromDrizzle, type Querier, type Transaction } from './index.js'
import { createInTurn, isD1Client, lock, supportsPostgresTransactions, withAdvisoryLock } from './locking.js'
import { createNeonHttpClient } from './postgres/neon-http.js'
import { createPgliteClient } from './postgres/pglite.js'
import { createD1Client } from './sqlite/d1.js'
import { isTransactionCapabilityError } from './transaction.js'

describe('supportsPostgresTransactions', () => {
  it('detects a transaction-capable adapter and its callback handle', async () => {
    const db = createPgliteClient()
    try {
      expect(supportsPostgresTransactions(db)).toBe(true)
      await db.transaction(async (tx) => {
        expect(supportsPostgresTransactions(tx)).toBe(true)
      })
    } finally {
      await db.$client.close()
    }
  })

  it('recognizes the query-only Neon HTTP handle despite its runtime method', () => {
    const db = createNeonHttpClient({ connectionString: 'postgresql://user:pass@db.example.test/app' })
    expect(typeof Reflect.get(db, 'transaction')).toBe('function')
    expect(supportsPostgresTransactions(db)).toBe(false)
  })
})

describe('createInTurn', () => {
  it('creates what is missing, in and outside of a transaction, and says what went wrong', async () => {
    const db = createPgliteClient()
    try {
      const table = sql`CREATE TABLE IF NOT EXISTS thing (id text PRIMARY KEY, note text DEFAULT '$$;')`
      await db.execute(createInTurn(table))
      await db.transaction(async (tx) => {
        await tx.execute(createInTurn(table))
        await tx.execute(createInTurn('CREATE INDEX IF NOT EXISTS thing_note_idx ON thing (note)'))
      })
      await db.execute(sql`INSERT INTO thing (id) VALUES ('a'), ('b')`)
      expect((await db.execute(sql`SELECT indexname FROM pg_indexes WHERE tablename = 'thing' ORDER BY 1`)).rows)
        .toEqual([{ indexname: 'thing_note_idx' }, { indexname: 'thing_pkey' }])
      // Two rows have the same note.
      await expect(db.execute(createInTurn('CREATE UNIQUE INDEX IF NOT EXISTS thing_note_uq ON thing (note)')))
        .rejects.toMatchObject({ cause: { code: '23505' } })
    } finally {
      await db.$client.close()
    }
  })
})

describe('isD1Client', () => {
  it('tells a D1 client from the PostgreSQL clients', async () => {
    expect(isD1Client(createD1Client({}))).toBe(true)
    expect(isD1Client(createNeonHttpClient({ connectionString: 'postgresql://user:pass@db.example.test/app' }))).toBe(false)
    const db = createPgliteClient()
    try {
      expect(isD1Client(db)).toBe(false)
      await db.transaction(async (tx) => expect(isD1Client(tx)).toBe(false))
    } finally {
      await db.$client.close()
    }
  })
})

describe('lock', () => {
  type Executes = { execute(query: ReturnType<typeof sql>): PromiseLike<unknown> }
  const keys = async (db: Executes, query: ReturnType<typeof sql>) => {
    const result = await db.execute(query)
    return (Array.isArray(result) ? result : (result as { rows: unknown[] }).rows).map((row) => (row as { key: string }).key)
  }
  /** The numbers of the locks that are held, as the server lists them. */
  const held = (db: Executes) => keys(db, sql`SELECT ((classid::bigint << 32) | objid::bigint)::text AS key FROM pg_locks WHERE locktype = 'advisory' ORDER BY 1`)

  it('holds a name until the transaction ends, on every kind of transaction', async () => {
    const db = createPgliteClient()
    const client = new PGlite()
    const plain = drizzle(client)
    try {
      await db.transaction(async (tx) => {
        await lock(tx, 'number:a')
        await lock(tx, 'number:a') // again does nothing
        // The same lock as in SQL that you wrote yourself.
        expect(await held(tx)).toEqual(await keys(tx, sql`SELECT hashtextextended('number:a', 0)::text AS key`))
        await tx.transaction((nested) => lock(nested, 'number:b'))
        expect(await held(tx)).toHaveLength(2)
      })
      expect(await held(db)).toEqual([])
      await plain.transaction(async (tx) => {
        await lock(fromDrizzle(tx), 'number:a')
        expect(await held(tx)).toHaveLength(1)
      })
    } finally {
      await db.$client.close()
      await client.close()
    }
  })

  it('refuses what is no open transaction, and an empty name', async () => {
    const db = createPgliteClient()
    try {
      let ended!: Transaction
      await db.transaction(async (tx) => {
        ended = tx
        for (const empty of ['', ' ', undefined]) await expect(lock(tx, empty as string)).rejects.toThrow('must not be empty')
      })
      const neon = createNeonHttpClient({ connectionString: 'postgresql://user:pass@db.example.test/app' })
      for (const outside of [db, neon, ended, createD1Client({})]) {
        await expect(lock(outside as unknown as Transaction, 'number:a')).rejects.toSatisfy(isTransactionCapabilityError)
      }
    } finally {
      await db.$client.close()
    }
  })
})

describe('withAdvisoryLock', () => {
  const heldLocks = async (db: Querier<any>) => {
    const result: unknown = await db.execute(sql`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory'`)
    return (Array.isArray(result) ? result : (result as { rows: { n: number }[] }).rows)[0].n as number
  }

  it('postgres: holds the lock while fn runs and until the transaction ends, on every kind of transaction', async () => {
    const db = createPgliteClient()
    const client = new PGlite()
    const plain = drizzle(client)
    try {
      await db.transaction(async (tx) => {
        expect(await withAdvisoryLock(tx, 123n, () => heldLocks(tx), 'postgres')).toBe(1)
        expect(await heldLocks(tx)).toBe(1)
      })
      expect(await heldLocks(db)).toBe(0)
      await db.transaction((outer) => outer.transaction(async (nested) => {
        expect(await withAdvisoryLock(nested, 123n, () => heldLocks(nested), 'postgres')).toBe(1)
      }))
      await plain.transaction(async (tx) => {
        const querier = tx as unknown as Querier
        expect(await withAdvisoryLock(querier, 123n, () => heldLocks(querier), 'postgres')).toBe(1)
      })
    } finally {
      await db.$client.close()
      await client.close()
    }
  })

  it('postgres: refuses a client outside a transaction and one whose transaction has ended, and does not call fn', async () => {
    const db = createPgliteClient()
    const client = new PGlite()
    const fn = vi.fn(async () => 'result')
    try {
      let ended!: Querier<any>
      await db.transaction(async (tx) => { ended = tx })
      const neon = createNeonHttpClient({ connectionString: 'postgresql://user:pass@db.example.test/app' })
      for (const outside of [db, drizzle(client), neon, ended]) {
        await expect(withAdvisoryLock(outside as unknown as Querier, 123n, fn, 'postgres')).rejects.toSatisfy(isTransactionCapabilityError)
      }
      expect(fn).not.toHaveBeenCalled()
    } finally {
      await db.$client.close()
      await client.close()
    }
  })

  it('sqlite: skips lock query, runs fn directly', async () => {
    const execute = vi.fn()
    const db = { execute } as unknown as Querier
    const fn = vi.fn().mockResolvedValue('result')

    const result = await withAdvisoryLock(db, 123n, fn, 'sqlite')

    expect(execute).not.toHaveBeenCalled()
    expect(fn).toHaveBeenCalledTimes(1)
    expect(result).toBe('result')
  })
})
