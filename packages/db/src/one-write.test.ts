import { neon as neonHttp } from '@neondatabase/serverless'
import { startD1 } from '@tooling/vitest-config/d1'
import { sql, type SQLWrapper } from 'drizzle-orm'
import { drizzle as drizzleNeonHttp } from 'drizzle-orm/neon-http'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fromDrizzle } from './index.js'
import { batchOnce, ChangedWhileReadingError, readTogether, together, writeOnce } from './one-write.js'
import { createPgliteClient } from './postgres/pglite.js'
import { createD1Client, isD1BatchError, type D1Client } from './sqlite/d1.js'

const TABLE = 'CREATE TABLE stock (id text PRIMARY KEY, pieces integer NOT NULL)'
type Reads = { execute(query: SQLWrapper): Promise<unknown> }
const piecesOf = async (db: Reads): Promise<number> => {
  const rows = await db.execute(sql`SELECT pieces FROM stock WHERE id = 'cup'`) as { pieces: number }[]
  return rows[0]!.pieces
}
/** Puts another thing on the shelf, when there is none with this name. */
const put = (id: string) => async (db: Reads) => {
  await db.execute(sql`SELECT 1`)
  return { checks: [sql`NOT EXISTS (SELECT 1 FROM stock WHERE id = ${id})`], writes: [sql`INSERT INTO stock VALUES (${id}, 1)`], result: id }
}
const names = async (db: Reads) => (await db.execute(sql`SELECT id FROM stock ORDER BY id`) as { id: string }[]).map(({ id }) => id)
/** Takes one piece away. `meanwhile` is what others do after the plan has read. */
const take = (meanwhile: () => Promise<unknown> = async () => undefined) => async (db: Reads) => {
  const pieces = await piecesOf(db)
  await meanwhile()
  return {
    checks: [sql`(SELECT pieces FROM stock WHERE id = 'cup') = ${pieces}`],
    writes: pieces === 0 ? [] : [sql`UPDATE stock SET pieces = ${pieces - 1} WHERE id = 'cup'`],
    result: pieces - 1,
  }
}

describe('writeOnce on PostgreSQL', () => {
  const db = createPgliteClient()
  beforeAll(async () => { await db.execute(sql.raw(TABLE)) })
  beforeEach(async () => { await db.execute(sql`INSERT INTO stock VALUES ('cup', 3) ON CONFLICT (id) DO UPDATE SET pieces = 3`) })
  afterAll(() => db.$client.close())
  const left = () => db.transaction((tx) => piecesOf(tx))

  it('saves everything or nothing', async () => {
    expect(await writeOnce(db, { lock: 'stock:cup' }, take())).toBe(2)
    expect(await left()).toBe(2)
    await expect(writeOnce(db, {}, async (reader) => {
      const { writes, ...plan } = await take()(reader)
      return { ...plan, writes: [...writes, sql`INSERT INTO stock VALUES ('cup', 9)`] }
    })).rejects.toThrow()
    expect(await left()).toBe(2)
  })

  it('is a part of your own transaction', async () => {
    await expect(db.transaction(async (tx) => {
      expect(await writeOnce(tx, { lock: 'stock:cup' }, take())).toBe(2)
      throw new Error('yours went wrong')
    })).rejects.toThrow('yours went wrong')
    expect(await left()).toBe(3)
  })

  it('saves several changes, or none of them', async () => {
    expect(await together(db, async (tx) => [await writeOnce(tx, {}, take()), await writeOnce(tx, {}, put('plate'))])).toEqual([2, 'plate'])
    await expect(together(db, async (tx) => { await writeOnce(tx, {}, take()); await writeOnce(tx, {}, put('plate')) })).rejects.toThrow()
    expect(await left()).toBe(2)
    await db.execute(sql`DELETE FROM stock WHERE id = 'plate'`)
  })

  it('refuses a client that has no transactions, before anything is read', async () => {
    const plan = vi.fn(take())
    await expect(writeOnce(fromDrizzle(drizzleNeonHttp(neonHttp('postgresql://user:pass@db.example.test/app'))), {}, plan)).rejects.toThrow('has no transactions')
    expect(plan).not.toHaveBeenCalled()
  })
})

describe('writeOnce on D1', () => {
  let db: D1Client, stop: () => Promise<void>
  beforeAll(async () => {
    const started = await startD1([TABLE])
    db = createD1Client(started.binding as Parameters<typeof createD1Client>[0])
    stop = started.stop
  })
  beforeEach(async () => { await db.execute(sql`INSERT INTO stock VALUES ('cup', 3) ON CONFLICT (id) DO UPDATE SET pieces = 3`) })
  afterAll(() => stop?.())
  const sellOne = () => db.execute(sql`UPDATE stock SET pieces = pieces - 1 WHERE id = 'cup'`)

  it('decides again when somebody else was faster', async () => {
    const meanwhile = vi.fn(sellOne).mockImplementation(async () => []).mockImplementationOnce(sellOne)
    expect(await writeOnce(db, { lock: 'stock:cup' }, take(meanwhile))).toBe(1)
    expect(meanwhile).toHaveBeenCalledTimes(2)
    expect(await piecesOf(db)).toBe(1)
  })

  it('gives up when it changes every time, and then has written nothing', async () => {
    await db.execute(sql`UPDATE stock SET pieces = 100 WHERE id = 'cup'`)
    const meanwhile = vi.fn(sellOne)
    const error: unknown = await writeOnce(db, {}, take(meanwhile)).catch((thrown: unknown) => thrown)
    expect(isD1BatchError(error)).toBe(true)
    expect(meanwhile).toHaveBeenCalledTimes(10)
    expect(await piecesOf(db)).toBe(90)
  })

  it('does not try again after any other error', async () => {
    const plan = vi.fn(async () => ({ checks: [], writes: [sql`UPDATE stock SET pieces = 0`, sql`INSERT INTO stock VALUES ('cup', 9)`], result: null }))
    await expect(writeOnce(db, {}, plan)).rejects.toThrow('UNIQUE')
    expect(plan).toHaveBeenCalledOnce()
    expect(await piecesOf(db)).toBe(3)
  })

  it('saves several changes in one batch, or none of them', async () => {
    const batch = vi.spyOn(db, 'batch')
    const both = (meanwhile?: () => Promise<unknown>) => together(db, async (joined) => [await writeOnce(joined, {}, take(meanwhile)), await together(joined, (inner) => writeOnce(inner, {}, put('plate')))])
    expect(await both()).toEqual([2, 'plate'])
    expect(batch).toHaveBeenCalledOnce()
    await db.execute(sql`DELETE FROM stock WHERE id = 'plate'`)

    // Somebody else is faster once, and both changes are made again.
    const meanwhile = vi.fn(sellOne).mockImplementation(async () => []).mockImplementationOnce(sellOne)
    expect(await both(meanwhile)).toEqual([0, 'plate'])
    expect(meanwhile).toHaveBeenCalledTimes(2)

    // The second one never fits again, so the first one is not saved either.
    await db.execute(sql`UPDATE stock SET pieces = 3 WHERE id = 'cup'`)
    await expect(both()).rejects.toThrow('malformed JSON')
    await expect(both()).rejects.toThrow('write 2 of 2')
    expect([await piecesOf(db), await names(db)]).toEqual([3, ['cup', 'plate']])
    await db.execute(sql`DELETE FROM stock WHERE id = 'plate'`)
    batch.mockRestore()
  })

  it('looks once more at a change that had nothing to write, because the others are saved with it', async () => {
    await db.execute(sql`UPDATE stock SET pieces = 0 WHERE id = 'cup'`)
    const restock = () => db.execute(sql`UPDATE stock SET pieces = 5 WHERE id = 'cup'`)
    const meanwhile = vi.fn(restock).mockImplementation(async () => []).mockImplementationOnce(restock)
    expect(await together(db, async (joined) => [await writeOnce(joined, {}, take(meanwhile)), await writeOnce(joined, {}, put('bowl'))])).toEqual([4, 'bowl'])
    expect([await piecesOf(db), await names(db)]).toEqual([4, ['bowl', 'cup']])
    await db.execute(sql`DELETE FROM stock WHERE id = 'bowl'`)
  })

  it('sends nothing when there is nothing to write', async () => {
    const batch = vi.spyOn(db, 'batch')
    expect(await batchOnce(db, async () => ({ items: [], result: 'as before' }))).toBe('as before')
    await db.execute(sql`UPDATE stock SET pieces = 0 WHERE id = 'cup'`)
    expect(await writeOnce(db, {}, take())).toBe(-1)
    expect(batch).not.toHaveBeenCalled()
    batch.mockRestore()
  })

  it('reads until two readings agree, also when a part of it reads like that itself', async () => {
    await db.execute(sql`UPDATE stock SET pieces = 3 WHERE id = 'cup'`)
    const change = () => db.execute(sql`UPDATE stock SET pieces = pieces + 1 WHERE id = 'cup'`)
    const read = vi.fn(async (client: Reads) => ({ pieces: await piecesOf(client), names: await names(client) }))
    expect(await readTogether(db, async (client) => {
      const result = await readTogether(client, read)
      if (read.mock.calls.length === 1) await change()
      return result
    })).toEqual({ pieces: 4, names: ['cup'] })
    expect(read).toHaveBeenCalledTimes(3)
    await expect(readTogether(db, async (client) => { await change(); return piecesOf(client) })).rejects.toThrow(ChangedWhileReadingError)
  })
})
