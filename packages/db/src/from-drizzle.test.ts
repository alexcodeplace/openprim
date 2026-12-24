import { PGlite } from '@electric-sql/pglite'
import { eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { pgTable, text } from 'drizzle-orm/pg-core'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { fromDrizzle, getTransactionIdentity, type PostgresTransaction, type TransactionalDatabase } from './index.js'
import { withAdvisoryLock } from './locking.js'
import { createPgliteClient } from './postgres/pglite.js'

const notes = pgTable('notes', { id: text('id').primaryKey(), body: text('body').notNull() })
const schema = { notes }
type S = typeof schema

const client = new PGlite()
/** A client as an app makes it, without this package. */
const db = drizzle(client, { schema })
beforeAll(() => client.exec('CREATE TABLE notes (id text PRIMARY KEY, body text NOT NULL)'))
beforeEach(() => db.delete(notes))
afterAll(() => client.close())

/** What our packages do with a transaction. */
async function save(tx: PostgresTransaction<S>, id: string) {
  getTransactionIdentity(tx)
  await tx.insert(notes).values({ id, body: 'ours' })
  const rows = await tx.execute<{ id: string }>(sql`select id from notes order by id`)
  return rows.map((row) => row.id)
}
const saved = async () => (await db.select().from(notes).orderBy(notes.id)).map(({ id }) => id)

describe('an open transaction of the app', () => {
  it('takes what a package writes, and gives plain rows', async () => {
    await db.transaction(async (tx) => {
      await tx.insert(notes).values({ id: 'a', body: 'theirs' })
      expect(await save(fromDrizzle(tx), 'b')).toEqual(['a', 'b'])
      // The app's own handle still gives what its driver gives.
      expect((await tx.execute(sql`select id from notes order by id`)).rows).toEqual([{ id: 'a' }, { id: 'b' }])
    })
    expect(await saved()).toEqual(['a', 'b'])
  })

  it('undoes both when the app throws', async () => {
    await expect(db.transaction(async (tx) => {
      await save(fromDrizzle(tx), 'a')
      throw new Error('changed my mind')
    })).rejects.toThrow('changed my mind')
    expect(await saved()).toEqual([])
  })

  it('is the same transaction each time, and another one is not', async () => {
    let earlier: unknown
    await db.transaction(async (tx) => {
      earlier = getTransactionIdentity(fromDrizzle(tx))
      expect(getTransactionIdentity(fromDrizzle(tx))).toBe(earlier)
      expect(fromDrizzle(fromDrizzle(tx) as never)).toBe(fromDrizzle(tx))
      await tx.transaction(async (inner) => { expect(getTransactionIdentity(fromDrizzle(inner))).not.toBe(earlier) })
    })
    await db.transaction(async (tx) => { expect(getTransactionIdentity(fromDrizzle(tx))).not.toBe(earlier) })
  })

  it('nests, locks and reads relations like one of ours', async () => {
    await db.transaction(async (tx) => {
      const ours = fromDrizzle(tx)
      await expect(ours.transaction(async (inner) => {
        await save(inner, 'gone')
        throw new Error('only this part')
      })).rejects.toThrow('only this part')
      expect(await withAdvisoryLock(ours, 7n, () => save(ours, 'kept'), 'postgres')).toEqual(['kept'])
      expect(await ours.query.notes.findFirst({ where: eq(notes.id, 'kept') })).toEqual({ id: 'kept', body: 'ours' })
    })
    expect(await saved()).toEqual(['kept'])
  })
})

describe('a client of the app', () => {
  it('opens transactions of ours, and stays as it was', async () => {
    const ours: TransactionalDatabase<S> = fromDrizzle(db)
    expect(fromDrizzle(db)).toBe(ours)
    let kept: PostgresTransaction<S> | undefined
    expect(await ours.transaction(async (tx) => { kept = tx; return save(tx, 'a') })).toEqual(['a'])
    expect(() => getTransactionIdentity(kept!)).toThrowError(expect.objectContaining({ code: 'transaction-capability', reason: 'inactive' }))
    expect(await ours.select().from(notes)).toEqual([{ id: 'a', body: 'ours' }])
    // Outside a transaction `execute` gives what the driver gives, as with the clients of this package.
    expect(await ours.execute(sql`select id from notes`)).toMatchObject({ rows: [{ id: 'a' }] })
    await db.transaction(async (tx) => {
      expect(() => getTransactionIdentity(tx as never)).toThrow()
      expect((await tx.execute(sql`select 1 as one`)).rows).toEqual([{ one: 1 }])
    })
  })

  it('of this package comes back unchanged', async () => {
    const own = createPgliteClient({ schema })
    expect(fromDrizzle(own as never)).toBe(own)
    await own.$client.close()
  })
})
