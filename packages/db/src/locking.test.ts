import { PGlite } from '@electric-sql/pglite'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { describe, it, expect } from 'vitest'
import { fromDrizzle, type Transaction } from './index.js'
import { createInTurn, isD1Client, lock, supportsPostgresTransactions } from './locking.js'
import { neon } from './postgres/neon.js'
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

  // The other half, a client that only has the method, is in postgres/neon.test.ts.
  it('knows that the client for Neon has transactions', () => {
    expect(supportsPostgresTransactions(neon('postgresql://user:pass@db.example.test/app'))).toBe(true)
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
    expect(isD1Client(neon('postgresql://user:pass@db.example.test/app'))).toBe(false)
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
      const http = neon('postgresql://user:pass@db.example.test/app')
      for (const outside of [db, http, ended, createD1Client({})]) {
        await expect(lock(outside as unknown as Transaction, 'number:a')).rejects.toSatisfy(isTransactionCapabilityError)
      }
    } finally {
      await db.$client.close()
    }
  })
})
