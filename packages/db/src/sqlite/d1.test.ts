import { describe, expect, it, vi } from 'vitest'
import { sql } from 'drizzle-orm'
import { Miniflare } from 'miniflare'
import { d1, d1AssertPreviousChanges, isD1BatchError } from './d1.js'

async function d1Binding() {
  const miniflare = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response("ok") } }',
    d1Databases: { DB: '00000000-0000-4000-8000-000000000019' },
  })
  return { miniflare, binding: await miniflare.getD1Database('DB') }
}

describe('d1', () => {
  it('has query and atomic batch capabilities, but no transaction', async () => {
    const { miniflare, binding } = await d1Binding()
    try {
      const db = d1(binding)
      expect(typeof db.execute).toBe('function')
      expect(typeof db.batch).toBe('function')
      expect('transaction' in db).toBe(false)
      await binding.exec('CREATE TABLE entries (id text primary key, value text not null)')
      await db.execute(sql`INSERT INTO entries VALUES ('one', 'query')`)
      await expect(db.execute<{ id: string; value: string }>(sql`SELECT * FROM entries`)).resolves.toEqual([
        { id: 'one', value: 'query' },
      ])
    } finally {
      await miniflare.dispose()
    }
  })

  it('submits heterogeneous prepared items through exactly one binding batch call', async () => {
    const statement = { bind: vi.fn(() => statement), all: vi.fn(), run: vi.fn() }
    const binding = {
      prepare: vi.fn(() => statement),
      batch: vi.fn().mockResolvedValue([
        { success: true, results: [], meta: {} },
        { success: true, results: [{ id: 'one', value: 'first' }], meta: {} },
      ]),
    }
    const db = d1(binding)
    const result = await db.batch([
      db.prepare(sql`INSERT INTO entries VALUES ('one', 'first')`),
      db.prepare<{ id: string; value: string }>(sql`SELECT * FROM entries`),
    ])
    expect(binding.batch).toHaveBeenCalledTimes(1)
    expect(result[1]).toEqual([{ id: 'one', value: 'first' }])
  })

  it('reports a batch to the logger once, with its statements and parameters in order, before sending it', async () => {
    const statement = { bind: vi.fn(() => statement), all: vi.fn(), run: vi.fn() }
    const binding = { prepare: vi.fn(() => statement), batch: vi.fn().mockRejectedValue(new Error('refused')) }
    const logQuery = vi.fn()
    const db = d1(binding, undefined, { logger: { logQuery } })
    const first = db.prepare(sql`UPDATE entries SET value = ${'a'} WHERE id = ${1}`)
    const second = db.prepare(sql`DELETE FROM entries WHERE id = ${2}`)
    expect(logQuery).not.toHaveBeenCalled()
    await expect(db.batch([first, second])).rejects.toSatisfy(isD1BatchError)
    expect(logQuery.mock.calls).toEqual([
      ['UPDATE entries SET value = ? WHERE id = ?;\nDELETE FROM entries WHERE id = ?', ['a', 1, 2]],
    ])
    await expect(db.batch([{} as never])).rejects.toSatisfy(isD1BatchError)
    expect(logQuery).toHaveBeenCalledTimes(1)
  })

  it('batches parameterized raw SQL through one real D1 binding batch', async () => {
    const { miniflare, binding } = await d1Binding()
    try {
      await binding.exec('CREATE TABLE entries (id text primary key, value text not null)')
      const db = d1(binding)
      const id = 'parameterized-one'
      const value = 'bound value'
      const result = await db.batch([
        db.prepare<{ id: string; value: string }>(sql`INSERT INTO entries (id, value) VALUES (${id}, ${value}) RETURNING id, value`),
      ])
      expect(result).toEqual([[{ id, value }]])
      await expect(db.execute<{ id: string; value: string }>(sql`SELECT id, value FROM entries`)).resolves.toEqual([{ id, value }])
    } finally {
      await miniflare.dispose()
    }
  })

  it('rejects invalid optimistic change-count guards before preparing a batch', () => {
    expect(() => d1AssertPreviousChanges(-1)).toThrowError(/non-negative safe integer/)
    expect(() => d1AssertPreviousChanges(Number.MAX_SAFE_INTEGER + 1)).toThrowError(/non-negative safe integer/)
  })

  it('rejects an empty atomic batch before calling the binding', async () => {
    const binding = { prepare: vi.fn(), batch: vi.fn() }
    const db = d1(binding)
    await expect(db.batch([] as unknown as [never])).rejects.toSatisfy(isD1BatchError)
    expect(binding.batch).not.toHaveBeenCalled()
  })

  it('can turn a stale CAS into a real D1 batch failure before later effects', async () => {
    const { miniflare, binding } = await d1Binding()
    try {
      await binding.exec('CREATE TABLE entries (id text primary key, version integer not null, value text not null); INSERT INTO entries VALUES (\'one\', 1, \'before\')')
      const db = d1(binding)

      await expect(db.batch([
        db.prepare(sql`UPDATE entries SET version = 2, value = 'after' WHERE id = 'one' AND version = 1`),
        db.prepare(d1AssertPreviousChanges()),
        db.prepare(sql`INSERT INTO entries VALUES ('two', 1, 'later')`),
      ])).resolves.toHaveLength(3)
      await expect(db.execute<{ id: string; version: number; value: string }>(sql`SELECT id, version, value FROM entries ORDER BY id`)).resolves.toEqual([
        { id: 'one', version: 2, value: 'after' },
        { id: 'two', version: 1, value: 'later' },
      ])

      await expect(db.batch([
        db.prepare(sql`UPDATE entries SET version = 3, value = 'must-rollback' WHERE id = 'one' AND version = 1`),
        db.prepare(d1AssertPreviousChanges()),
        db.prepare(sql`INSERT INTO entries VALUES ('three', 1, 'must-not-commit')`),
      ])).rejects.toSatisfy(isD1BatchError)
      await expect(db.execute<{ id: string; version: number; value: string }>(sql`SELECT id, version, value FROM entries ORDER BY id`)).resolves.toEqual([
        { id: 'one', version: 2, value: 'after' },
        { id: 'two', version: 1, value: 'later' },
      ])
    } finally {
      await miniflare.dispose()
    }
  })

  it('rolls back a valid write when a later statement in the real D1 batch fails', async () => {
    const { miniflare, binding } = await d1Binding()
    try {
      await binding.exec('CREATE TABLE entries (id text primary key, value text not null)')
      const db = d1(binding)
      await expect(db.batch([
        db.prepare(sql`INSERT INTO entries VALUES ('rolled-back', 'nope')`),
        db.prepare(sql`INSERT INTO missing_table VALUES ('fails')`),
      ])).rejects.toSatisfy(isD1BatchError)
      await expect(db.execute<{ id: string }>(sql`SELECT id FROM entries`)).resolves.toEqual([])
    } finally {
      await miniflare.dispose()
    }
  })
})
