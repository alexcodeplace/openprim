import { d1 } from '@openprim/db/d1'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createVisitCounter } from './counter.js'
import { VisitsValidationError } from './errors.js'
import { pushSchema, visitsDays, visitsSchema } from './schema.js'
import { bothDatabases, daysOf, detailsOf, empty, look, makeD1Harness, type TestDb } from './test-kit.js'

const NOON = '2026-06-18T12:00:00Z'
const setClock = (time: string) => { vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: new Date(time) }) }

/** What the runtime was told to wait for. */
const work: Promise<void>[] = []
const waitUntil = (writing: Promise<void>) => { work.push(writing) }
/**
 * Lets the writers finish. From here on the clock is the real one, because the clients of the databases have timers of their own. A writer only
 * asks its database after this, since its timer does no more than resolve a promise. To go on counting, set the clock again.
 */
const saved = async () => {
  if (vi.isFakeTimers()) {
    // Nobody would ever wake a writer that still sleeps.
    expect(vi.getTimerCount()).toBe(0)
    vi.useRealTimers()
  }
  return Promise.all(work.splice(0))
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  work.length = 0
})

const databases = await bothDatabases()
beforeAll(async () => { for (const [, { db }] of databases) await pushSchema(db) })
beforeEach(async () => { for (const [, { db }] of databases) await empty(db) })
afterAll(async () => { for (const [, { teardown }] of databases) await teardown() })

describe.each(databases)('counting on %s', (name, { db }) => {
  const collectMs = name === 'D1' ? 20_000 : 2_000

  it('adds views up in memory and writes them as one sum', async () => {
    const counter = createVisitCounter({ timeZone: 'UTC' })
    setClock(NOON)
    counter.count(look('/about', 'news.example'), { db, waitUntil })
    counter.count(look('/about', 'news.example'), { db, waitUntil })
    counter.count(look('/'), { db, waitUntil })
    counter.count(look('/search', '', 'red shoes'), { db, waitUntil })
    expect(work).toHaveLength(1)

    vi.advanceTimersByTime(collectMs - 1)
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(1)
    await saved()
    expect(await daysOf(db)).toEqual([{ day: '2026-06-18', views: 4, visits: 3, details: 6 }])
    expect(await detailsOf(db)).toEqual(['page / 1', 'page /about 2', 'page /search 1', 'search red shoes 1', 'source  1', 'source news.example 2'])

    setClock(NOON)
    counter.count(look('/about'), { db, waitUntil })
    vi.advanceTimersByTime(collectMs)
    await saved()
    expect(await daysOf(db)).toMatchObject([{ views: 5, visits: 3 }])
    expect(await detailsOf(db)).toContain('page /about 3')
  })

  it('loses and doubles nothing when many servers write at the same moment', async () => {
    const servers = Array.from({ length: 60 }, () => createVisitCounter({ timeZone: 'UTC', collectMs: 0 }))
    const pages = Array.from({ length: 30 }, (_, index) => `/page-${index}`)
    setClock(NOON)
    servers.forEach((counter, index) => {
      // Half of them see the pages in another order.
      for (const page of index % 2 ? pages : [...pages].reverse()) counter.count(look(page, 'news.example'), { db, waitUntil })
    })
    expect(work).toHaveLength(60)
    vi.advanceTimersByTime(1)
    await saved()
    expect(await daysOf(db)).toEqual([{ day: '2026-06-18', views: 1800, visits: 1800, details: 60 * 31 }])
    expect(await detailsOf(db)).toEqual([...pages.map((page) => `page ${page} 60`), 'source news.example 1800'].sort())
  })

  it('keeps 200 names in one sum, and counts the views of all of them', async () => {
    const counter = createVisitCounter({ timeZone: 'UTC', collectMs: 0 })
    setClock(NOON)
    for (let index = 0; index < 300; index += 1) counter.count(look(`/page-${index}`), { db, waitUntil })
    counter.count(look('/page-1'), { db, waitUntil })
    vi.advanceTimersByTime(1)
    await saved()
    expect(await daysOf(db)).toEqual([{ day: '2026-06-18', views: 301, visits: 0, details: 200 }])
    const names = await detailsOf(db)
    expect(names).toHaveLength(200)
    expect(names).toContain('page /page-1 2')
  })

  it.each([
    ['www.News.example:8080', 'news.example'],
    ['Summer letter', 'summer letter'],
    ['https://news.example/private?mail=ada@example.test', ''],
    ['ada@example.test', ''],
    ['<script>', ''],
    ['x'.repeat(101), ''],
  ])('keeps the host or the campaign of %j', async (from, source) => {
    const counter = createVisitCounter({ timeZone: 'UTC', collectMs: 0 })
    counter.count(look('/', from), { db, waitUntil })
    await saved()
    expect(await detailsOf(db)).toEqual(['page / 1', `source ${source} 1`])
  })

  it('gives a sum to the next view when the one who had to write it is gone', async () => {
    const counter = createVisitCounter({ timeZone: 'UTC' })
    setClock(NOON)
    counter.count(look('/a'), { db, waitUntil })
    // The runtime ended the request.
    vi.clearAllTimers()
    work.length = 0

    vi.advanceTimersByTime(collectMs + 9_999)
    counter.count(look('/a'), { db, waitUntil })
    expect(work).toHaveLength(0)
    vi.advanceTimersByTime(1)
    counter.count(look('/b'), { db, waitUntil })
    expect(work).toHaveLength(1)
    vi.advanceTimersByTime(collectMs)
    await saved()
    expect(await daysOf(db)).toMatchObject([{ views: 3 }])
    expect(await detailsOf(db)).toEqual(['page /a 2', 'page /b 1'])
  })

  it('writes a sum once when the one who had to write it was only late', async () => {
    const counter = createVisitCounter({ timeZone: 'UTC' })
    setClock(NOON)
    counter.count(look('/a'), { db, waitUntil })
    // The clock goes on, and the timer does not.
    vi.setSystemTime(Date.parse(NOON) + collectMs + 10_000)
    counter.count(look('/a'), { db, waitUntil })
    expect(work).toHaveLength(2)
    vi.advanceTimersByTime(collectMs)
    await saved()
    expect(await daysOf(db)).toMatchObject([{ views: 2 }])
    expect(await detailsOf(db)).toEqual(['page /a 2'])
  })

  it.each([
    ['Pacific/Auckland', '2026-12-24T10:59:59.500Z', '2026-12-24', '2026-12-25'],
    ['America/New_York', '2026-12-25T04:59:59.500Z', '2026-12-24', '2026-12-25'],
    ['UTC', '2026-12-31T23:59:59.500Z', '2026-12-31', '2027-01-01'],
  ])('ends a day at midnight in %s', async (timeZone, justBefore, day, next) => {
    const counter = createVisitCounter({ timeZone })
    setClock(justBefore)
    counter.count(look('/late', 'news.example'), { db, waitUntil })
    counter.count(look('/late'), { db, waitUntil })
    vi.advanceTimersByTime(500)
    counter.count(look('/early'), { db, waitUntil })
    vi.advanceTimersByTime(collectMs)
    await saved()
    expect(await daysOf(db)).toEqual([{ day, views: 2, visits: 1, details: 2 }, { day: next, views: 1, visits: 0, details: 1 }])
  })

  it('writes what an earlier day left behind to that day', async () => {
    const counter = createVisitCounter({ timeZone: 'UTC' })
    setClock('2026-06-18T23:59:50Z')
    counter.count(look('/a'), { db, waitUntil })
    vi.clearAllTimers()
    work.length = 0
    vi.setSystemTime(new Date('2026-06-19T09:00:00Z'))
    counter.count(look('/b'), { db, waitUntil })
    vi.advanceTimersByTime(collectMs)
    await saved()
    expect(await daysOf(db)).toMatchObject([{ day: '2026-06-18', views: 1 }, { day: '2026-06-19', views: 1 }])
  })

  it('reports a sum that could not be written, and goes on with the next one', async () => {
    const away = new Error('away')
    const broken = Object.create(db, { insert: { value: () => { throw away } } }) as TestDb
    const report = vi.fn()
    const counter = createVisitCounter({ timeZone: 'UTC', collectMs: 0, report })
    counter.count(look('/lost'), { db: broken, waitUntil })
    await expect(saved()).resolves.toEqual([undefined])
    expect(report.mock.calls).toEqual([[away]])
    counter.count(look('/kept'), { db, waitUntil })
    await saved()
    expect(await detailsOf(db)).toEqual(['page /kept 1'])

    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    createVisitCounter({ timeZone: 'UTC', collectMs: 0 }).count(look('/lost'), { db: broken, waitUntil })
    await saved()
    expect(log.mock.calls).toEqual([[away]])

    // On a server of your own nobody looks at the work, so an error in it would end the process.
    const worse = new Error('the report is away, too')
    createVisitCounter({ timeZone: 'UTC', collectMs: 0, report: () => { throw worse } }).count(look('/lost'), { db: broken, waitUntil })
    await expect(saved()).resolves.toEqual([undefined])
    expect(log.mock.calls).toEqual([[away], [worse]])
  })
})

it('refuses a time zone and a time that it can not use', () => {
  expect(() => createVisitCounter({ timeZone: 'Mars/Base' })).toThrow(VisitsValidationError)
  for (const collectMs of [-1, Number.NaN, 2 ** 31]) expect(() => createVisitCounter({ timeZone: 'UTC', collectMs })).toThrow(VisitsValidationError)
})

describe('a busy day', () => {
  const [[, postgres], [, d1Database]] = databases

  /** Five views of one page, on a day that has asked for so many rows before. `random` decides whether a part of a row is written. */
  async function fiveViews(db: TestDb, details: number, random: number): Promise<string[]> {
    await empty(db)
    vi.spyOn(Math, 'random').mockReturnValue(random)
    await db.insert(visitsDays).values({ day: '2026-06-18', views: 0, visits: 0, details })
    setClock(NOON)
    const counter = createVisitCounter({ timeZone: 'UTC', collectMs: 0 })
    for (let view = 0; view < 5; view += 1) counter.count(look('/a'), { db, waitUntil })
    vi.advanceTimersByTime(1)
    await saved()
    // The totals are exact, however busy the day is.
    expect(await daysOf(db)).toEqual([{ day: '2026-06-18', views: 5, visits: 0, details: details + 1 }])
    return detailsOf(db)
  }

  it.each([
    [9_999, ['page /a 5'], ['page /a 5']],
    [10_000, ['page /a 6'], ['page /a 4']],
    [19_999, ['page /a 6'], ['page /a 4']],
    [20_000, ['page /a 8'], ['page /a 4']],
    [30_000, ['page /a 8'], []],
    [40_000, ['page /a 16'], []],
    [5_000_000, ['page /a 16'], []],
  ])('after %i rows of details, D1 writes a part and counts it as often', async (details, up, down) => {
    expect(await fiveViews(d1Database.db, details, 0)).toEqual(up)
    expect(await fiveViews(d1Database.db, details, 0.999)).toEqual(down)
  })

  it('stays right on average', async () => {
    let total = 0
    for (let draw = 0; draw < 16; draw += 1) {
      const [row] = await fiveViews(d1Database.db, 40_000, (draw + 0.5) / 16)
      total += Number(row?.split(' ').at(-1) ?? 0)
    }
    expect(total / 16).toBe(5)
  })

  it('writes the last rows that fit in full, and only a part of those after them', async () => {
    const { db } = d1Database
    await db.insert(visitsDays).values({ day: '2026-06-18', views: 0, visits: 0, details: 9_998 })
    vi.spyOn(Math, 'random').mockReturnValue(0.999)
    setClock(NOON)
    const counter = createVisitCounter({ timeZone: 'UTC', collectMs: 0 })
    for (const page of ['/a', '/b', '/c', '/d']) counter.count(look(page), { db, waitUntil })
    vi.advanceTimersByTime(1)
    await saved()
    expect(await detailsOf(db)).toEqual(['page /a 1', 'page /b 1'])
  })

  it('is written in full on PostgreSQL', async () => {
    expect(await fiveViews(postgres.db, 5_000_000, 0.999)).toEqual(['page /a 5'])
  })
})

it('writes one row for the day and one for each name on D1, which bills them', async () => {
  const { db, binding, teardown } = await makeD1Harness()
  try {
    await pushSchema(db)
    /** How many rows D1 counted for each statement. */
    const written: number[] = []
    type Statement = { bind(...values: unknown[]): Statement; all(): Promise<{ results: object[]; meta: { rows_written: number } }> }
    const counting = {
      prepare: (query: string) => ({
        bind: (...values: unknown[]) => {
          const all = async () => {
            const answer = await (binding as { prepare(query: string): Statement }).prepare(query).bind(...values).all()
            written.push(answer.meta.rows_written)
            return answer
          }
          return { all, run: all, raw: async () => (await all()).results.map((row) => Object.values(row)) }
        },
      }),
    }
    const counter = createVisitCounter({ timeZone: 'UTC', collectMs: 0 })
    for (const rows of ['new', 'there already']) {
      written.length = 0
      setClock(NOON)
      counter.count(look('/about', 'news.example'), { db: d1(counting, visitsSchema), waitUntil })
      vi.advanceTimersByTime(1)
      await saved()
      // One statement for the day and one for both names.
      expect(written).toHaveLength(2)
      // Two new rows, and none for an index.
      if (rows === 'new') expect(written[1]).toBe(2)
    }
    expect(await detailsOf(db)).toEqual(['page /about 2', 'source news.example 2'])
  } finally {
    await teardown()
  }
})
