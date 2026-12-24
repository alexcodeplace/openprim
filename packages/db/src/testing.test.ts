import { eq, inArray, sql } from 'drizzle-orm'
import { integer, pgTable, text } from 'drizzle-orm/pg-core'
import { integer as sqliteInteger, sqliteTable, text as sqliteText } from 'drizzle-orm/sqlite-core'
import { Miniflare } from 'miniflare'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { pglite } from './postgres/pglite.js'
import { d1 as openprimD1, type D1Client } from './sqlite/d1.js'
import {
  countQueries,
  createQueryCounter,
  expectQueriesIndependentOf,
  expectQueryBudget,
  isQueryCountError,
  QueryCountError,
} from './testing.js'

const authors = pgTable('authors', {
  id: integer('id').primaryKey(),
  name: text('name').notNull(),
})
const books = pgTable('books', {
  id: integer('id').primaryKey(),
  authorId: integer('author_id').notNull(),
})

const counter = createQueryCounter()
const db = pglite({ authors, books }, { logger: counter })

beforeAll(async () => {
  await db.execute(sql`CREATE TABLE authors (id integer PRIMARY KEY, name text NOT NULL)`)
  await db.execute(sql`CREATE TABLE books (id integer PRIMARY KEY, author_id integer NOT NULL)`)
})
afterAll(async () => { await db.$client.close() })
beforeEach(async () => { await seed(0) })

/** Leaves exactly `size` authors with one book each. */
async function seed(size: number): Promise<void> {
  await db.delete(books)
  await db.delete(authors)
  const ids = Array.from({ length: size }, (_, index) => index + 1)
  if (ids.length === 0) return
  await db.insert(authors).values(ids.map((id) => ({ id, name: `reader-${id}@example.test` })))
  await db.insert(books).values(ids.map((id) => ({ id, authorId: id })))
}

async function booksOneAuthorAtATime() {
  const found = await db.select().from(authors)
  const lists = []
  for (const author of found) lists.push(await db.select().from(books).where(eq(books.authorId, author.id)))
  return lists.flat()
}

async function booksInOneQuery() {
  const found = await db.select().from(authors)
  return db.select().from(books).where(inArray(books.authorId, found.map((author) => author.id)))
}

async function failure(work: Promise<unknown>): Promise<QueryCountError> {
  const error: unknown = await work.then(() => undefined, (reason: unknown) => reason)
  if (!isQueryCountError(error)) throw new Error('expected a QueryCountError', { cause: error })
  return error
}

describe('countQueries', () => {
  it('returns the result, the count and the statement texts in order', async () => {
    await seed(2)
    const counted = await countQueries(counter, booksInOneQuery)
    expect(counted.result).toHaveLength(2)
    expect(counted.queries).toBe(2)
    expect(counted.statements).toEqual([
      'select "id", "name" from "authors"',
      'select "id", "author_id" from "books" where "books"."author_id" in ($1, $2)',
    ])
  })

  it('counts a query builder that the work returns without awaiting it', async () => {
    const counted = await countQueries(counter, () => db.select().from(authors))
    expect(counted.result).toEqual([])
    expect(counted.queries).toBe(1)
  })

  it('reports zero without failing, and ignores queries sent outside the work', async () => {
    const counted = await countQueries(counter, () => 'no query')
    await db.select().from(authors)
    expect(counted).toEqual({ result: 'no query', queries: 0, statements: [] })
  })

  it('keeps bound parameter values out of what it reports', async () => {
    const counted = await countQueries(counter, () =>
      db.select().from(authors).where(eq(authors.name, 'private@example.test')))
    expect(counted.statements).toEqual(['select "id", "name" from "authors" where "authors"."name" = $1'])
    expect(JSON.stringify(counted)).not.toContain('private@example.test')
  })

  it('counts the statements of a transaction, its savepoints, and a statement that fails', async () => {
    const flat = await countQueries(counter, () => db.transaction(async (tx) => {
      await tx.select().from(authors)
      await tx.select().from(books)
    }))
    // PGlite runs BEGIN and COMMIT in the driver, where Drizzle cannot see them.
    expect(flat.queries).toBe(2)

    const nested = await countQueries(counter, () => db.transaction(async (tx) => {
      await tx.transaction(async (inner) => { await inner.select().from(authors) })
    }))
    expect(nested.statements).toEqual(['savepoint sp1', 'select "id", "name" from "authors"', 'release savepoint sp1'])

    const failed = await countQueries(counter, async () => {
      await expect(db.execute(sql`SELECT * FROM missing_table`)).rejects.toThrow()
    })
    expect(failed.statements).toEqual(['SELECT * FROM missing_table'])
  })
})

describe('expectQueriesIndependentOf', () => {
  it('catches an operation that sends one query per row', async () => {
    const error = await failure(expectQueriesIndependentOf(counter, { seed, run: booksOneAuthorAtATime }))
    const repeated = 'select "id", "author_id" from "books" where "books"."author_id" = $1'
    expect(error.reason).toBe('size-dependent')
    expect(error.counts).toEqual([2, 11])
    expect(error.statement).toBe(repeated)
    expect(error.message).toContain('2 queries at size 1')
    expect(error.message).toContain('11 queries at size 10')
    expect(error.message).toContain('1 time at size 1')
    expect(error.message).toContain('10 times at size 10')
    expect(error.message).toContain(repeated)
    expect(`${error.message}${JSON.stringify(error)}`).not.toContain('@example.test')
  })

  it('passes the set-based twin and returns both measurements, without the seeding', async () => {
    const seeded: number[] = []
    const [small, large] = await expectQueriesIndependentOf(counter, {
      seed: async (size) => { seeded.push(size); await seed(size) },
      run: booksInOneQuery,
    })
    expect(seeded).toEqual([1, 10])
    expect([small.size, small.queries, small.result.length]).toEqual([1, 2, 1])
    expect([large.size, large.queries, large.result.length]).toEqual([10, 2, 10])
  })

  it('seeds the sizes it is given, and names the repeated statement when the sizes are close', async () => {
    const error = await failure(expectQueriesIndependentOf(counter, {
      sizes: [1, 2],
      seed,
      // The IN lists differ between the sizes too, so each of them is also a changed statement.
      run: async () => { await booksInOneQuery(); await booksOneAuthorAtATime() },
    }))
    expect(error.counts).toEqual([4, 5])
    expect(error.statement).toBe('select "id", "author_id" from "books" where "books"."author_id" = $1')
  })

  it('refuses an operation that sent nothing, because a detached counter would always pass', async () => {
    const detached = createQueryCounter()
    const error = await failure(expectQueriesIndependentOf(detached, { seed, run: booksOneAuthorAtATime }))
    expect(error.reason).toBe('no-queries')
    expect(error.message).toContain('logger')
  })

  it('reports a run that sent queries at one size only as a difference', async () => {
    let runs = 0
    const error = await failure(expectQueriesIndependentOf(counter, {
      seed,
      run: async () => { if (runs++ === 0) await db.select().from(authors) },
    }))
    expect([error.reason, error.counts]).toEqual(['size-dependent', [1, 0]])
  })

  it.each([
    ['descending', [10, 1]],
    ['equal', [5, 5]],
    ['zero', [0, 10]],
    ['fractional', [1.5, 10]],
    ['one size', [1]],
    ['three sizes', [1, 2, 3]],
    ['not a list', 10],
  ])('rejects invalid sizes before seeding: %s', async (_name, sizes) => {
    const seeding = vi.fn()
    const error = await failure(expectQueriesIndependentOf(counter, {
      sizes: sizes as unknown as readonly [number, number], seed: seeding, run: booksInOneQuery,
    }))
    expect(error.reason).toBe('invalid-input')
    expect(seeding).not.toHaveBeenCalled()
  })
})

describe('expectQueryBudget', () => {
  it('passes up to the maximum and returns the measurement', async () => {
    await seed(3)
    const counted = await expectQueryBudget(counter, 2, booksInOneQuery)
    expect([counted.queries, counted.result.length]).toEqual([2, 3])
  })

  it('throws above the maximum and names the most repeated statement', async () => {
    await seed(3)
    const error = await failure(expectQueryBudget(counter, 3, booksOneAuthorAtATime))
    expect(error.reason).toBe('over-budget')
    expect(error.counts).toEqual([4])
    expect(error.statement).toBe('select "id", "author_id" from "books" where "books"."author_id" = $1')
    expect(error.message).toContain('4 queries')
    expect(error.message).toContain('at most 3')
    expect(error.message).toContain('3 times')
  })

  it('refuses an operation that sent nothing', async () => {
    const error = await failure(expectQueryBudget(createQueryCounter(), 5, booksInOneQuery))
    expect([error.reason, error.counts]).toEqual(['no-queries', [0]])
  })

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('rejects the maximum %s before running', async (max) => {
    const work = vi.fn()
    const error = await failure(expectQueryBudget(counter, max, work))
    expect(error.reason).toBe('invalid-input')
    expect(work).not.toHaveBeenCalled()
  })
})

describe('one measurement at a time', () => {
  it('passes an error of the operation or the seeding through unchanged and stays usable', async () => {
    const thrown = new Error('the operation failed')
    const fail = () => { throw thrown }
    const failAfterQuery = async () => { await db.select().from(authors); throw thrown }
    await expect(countQueries(counter, failAfterQuery)).rejects.toBe(thrown)
    await expect(expectQueryBudget(counter, 1, fail)).rejects.toBe(thrown)
    await expect(expectQueriesIndependentOf(counter, { seed, run: failAfterQuery })).rejects.toBe(thrown)
    await expect(expectQueriesIndependentOf(counter, { seed: fail, run: booksInOneQuery })).rejects.toBe(thrown)
    expect((await countQueries(counter, () => db.select().from(authors))).queries).toBe(1)
  })

  it('refuses a parallel measurement without running it or disturbing the first', async () => {
    let finish = () => {}
    const gate = new Promise<void>((resolve) => { finish = resolve })
    const first = countQueries(counter, async () => { await gate; await db.select().from(authors) })
    const second = vi.fn()
    const error = await failure(countQueries(counter, second))
    finish()
    expect(error.reason).toBe('overlap')
    expect(second).not.toHaveBeenCalled()
    expect((await first).queries).toBe(1)
  })

  it('refuses a nested measurement, during seeding too, so seeding is never counted elsewhere', async () => {
    const nested = () => countQueries(counter, () => db.select().from(authors))
    expect((await failure(countQueries(counter, nested))).reason).toBe('overlap')
    expect((await failure(expectQueriesIndependentOf(counter, { seed: nested, run: booksInOneQuery }))).reason)
      .toBe('overlap')
  })

  it('lets two counters measure at the same time', async () => {
    const other = createQueryCounter()
    const inner = await countQueries(counter, () => countQueries(other, () => db.select().from(authors)))
    expect([inner.queries, inner.result.queries]).toEqual([1, 0])
  })

  it('rejects a logger that is not a counter, and work that is not a function', async () => {
    const plain = { logQuery: () => undefined }
    expect((await failure(countQueries(plain, () => 1))).reason).toBe('invalid-input')
    const missing = undefined as unknown as () => unknown
    expect((await failure(countQueries(counter, missing))).reason).toBe('invalid-input')
    expect((await failure(expectQueriesIndependentOf(counter, { seed: missing, run: booksInOneQuery }))).reason)
      .toBe('invalid-input')
    expect((await failure(expectQueriesIndependentOf(counter, { seed, run: missing }))).reason).toBe('invalid-input')
  })
})

it('recognizes its error by shape, across copies of the module', () => {
  const error = new QueryCountError('overlap', 'text')
  expect(isQueryCountError(error)).toBe(true)
  expect(isQueryCountError({ code: 'query-count', reason: 'no-queries' })).toBe(true)
  expect(isQueryCountError({ code: 'query-count', reason: 'unknown' })).toBe(false)
  expect(isQueryCountError({ code: 'other', reason: 'overlap' })).toBe(false)
  expect(isQueryCountError(null)).toBe(false)
})

describe('on D1', () => {
  const notes = sqliteTable('notes', { id: sqliteInteger('id').primaryKey(), body: sqliteText('body').notNull() })
  const d1Counter = createQueryCounter()
  let miniflare: Miniflare
  let d1: D1Client

  beforeAll(async () => {
    miniflare = new Miniflare({
      modules: true,
      script: 'export default { fetch() { return new Response("ok") } }',
      d1Databases: { DB: '00000000-0000-4000-8000-000000000020' },
    })
    const binding = await miniflare.getD1Database('DB')
    await binding.exec('CREATE TABLE notes (id integer primary key, body text not null)')
    d1 = openprimD1(binding, undefined, { logger: d1Counter })
  })
  afterAll(async () => { await miniflare.dispose() })

  async function seedNotes(size: number): Promise<void> {
    await d1.delete(notes)
    for (let id = 1; id <= size; id += 1) await d1.insert(notes).values({ id, body: 'before' })
  }
  const update = (id: number) => d1.prepare(sql`UPDATE notes SET body = ${'private text'} WHERE id = ${id}`)

  it('catches one query per row and passes the set-based twin', async () => {
    const perRow = async () => {
      for (const { id } of await d1.select().from(notes)) {
        await d1.execute(sql`SELECT body FROM notes WHERE id = ${id}`)
      }
    }
    const error = await failure(expectQueriesIndependentOf(d1Counter, { seed: seedNotes, run: perRow }))
    expect([error.counts, error.statement]).toEqual([[2, 11], 'SELECT body FROM notes WHERE id = ?'])
    const [, large] = await expectQueriesIndependentOf(d1Counter, {
      seed: seedNotes, run: () => d1.select().from(notes),
    })
    expect([large.queries, large.result.length]).toEqual([1, 10])
  })

  it('counts a batch as one query, whatever it holds, and catches one batch per row', async () => {
    const oneBatch = async () => {
      const [first, ...rest] = (await d1.select().from(notes)).map(({ id }) => update(id))
      if (first) await d1.batch([first, ...rest])
    }
    const [small, large] = await expectQueriesIndependentOf(d1Counter, { seed: seedNotes, run: oneBatch })
    expect([small.queries, large.queries]).toEqual([2, 2])
    expect(large.statements[1]?.split(';\n')).toEqual(Array(10).fill('UPDATE notes SET body = ? WHERE id = ?'))
    expect(JSON.stringify(large)).not.toContain('private text')

    const batchPerRow = async () => {
      for (const { id } of await d1.select().from(notes)) await d1.batch([update(id)])
    }
    const error = await failure(expectQueriesIndependentOf(d1Counter, { seed: seedNotes, run: batchPerRow }))
    expect(error.counts).toEqual([2, 11])
  })
})
