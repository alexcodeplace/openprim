import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { isVisitsValidationError } from './errors.js'
import { forgetVisits, readVisits } from './read.js'
import { pushSchema, visitsCounts, visitsDays, type VisitKind } from './schema.js'
import { bothDatabases, daysOf, detailsOf, empty, type TestDb } from './test-kit.js'

const now = new Date('2026-06-18T12:00:00Z')
const week = { days: 7, timeZone: 'UTC', now }

const addDay = (db: TestDb, day: string, views: number, visits: number, details = 0) => db.insert(visitsDays).values({ day, views, visits, details })
const addDetail = (db: TestDb, kind: VisitKind, day: string, name: string, amount: number) => db.insert(visitsCounts).values({ kind, day, name, amount })

describe.each(await bothDatabases())('reading on %s', (name, { db, teardown }) => {
  beforeAll(() => pushSchema(db))
  beforeEach(() => empty(db))
  afterAll(() => teardown())

  it('has every day of the period and no other, also before anything was counted', async () => {
    const visits = await readVisits(db, week)
    expect(visits.timeline.map(({ day }) => day)).toEqual([
      '2026-06-12', '2026-06-13', '2026-06-14', '2026-06-15', '2026-06-16', '2026-06-17', '2026-06-18',
    ])
    expect(visits.timeline.every(({ views, visits }) => views === 0 && visits === 0)).toBe(true)
    expect(visits).toMatchObject({ before: null, since: null, pages: [], sources: [], searches: [], estimated: false })
  })

  it('adds up the lists over the days of the period, the largest first', async () => {
    await addDay(db, '2026-06-11', 9, 9)
    await addDay(db, '2026-06-12', 3, 2)
    await addDay(db, '2026-06-18', 5, 3)
    await addDay(db, '2026-06-19', 7, 7)
    await addDetail(db, 'page', '2026-06-11', '/too-early', 9)
    await addDetail(db, 'page', '2026-06-12', '/about', 1)
    await addDetail(db, 'page', '2026-06-12', '/contact', 2)
    await addDetail(db, 'page', '2026-06-18', '/about', 4)
    await addDetail(db, 'page', '2026-06-19', '/too-late', 7)
    await addDetail(db, 'source', '2026-06-18', '', 2)
    await addDetail(db, 'source', '2026-06-18', 'news.example', 1)
    await addDetail(db, 'search', '2026-06-18', 'red shoes', 1)

    const visits = await readVisits(db, week)
    expect(visits.timeline.at(0)).toEqual({ day: '2026-06-12', views: 3, visits: 2 })
    expect(visits.timeline.at(1)).toEqual({ day: '2026-06-13', views: 0, visits: 0 })
    expect(visits.timeline.at(-1)).toEqual({ day: '2026-06-18', views: 5, visits: 3 })
    expect(visits.pages).toEqual([{ name: '/about', amount: 5 }, { name: '/contact', amount: 2 }])
    expect(visits.sources).toEqual([{ name: '', amount: 2 }, { name: 'news.example', amount: 1 }])
    expect(visits.searches).toEqual([{ name: 'red shoes', amount: 1 }])
  })

  it('compares with the days before only when all of them were counted', async () => {
    await addDay(db, '2026-06-06', 4, 1)
    await addDay(db, '2026-06-11', 2, 1)
    await addDay(db, '2026-06-12', 100, 100)
    expect(await readVisits(db, week)).toMatchObject({ since: '2026-06-06', before: null })
    await addDay(db, '2026-06-05', 1, 1)
    expect(await readVisits(db, week)).toMatchObject({ since: '2026-06-05', before: { views: 7, visits: 3 } })
    await addDay(db, '2025-01-01', 50, 50)
    expect(await readVisits(db, week)).toMatchObject({ since: '2025-01-01', before: { views: 7, visits: 3 } })
  })

  it('gives as many names as asked for, and 10 otherwise', async () => {
    for (let index = 1; index <= 12; index += 1) await addDetail(db, 'page', '2026-06-18', `/page-${index}`, index)
    expect((await readVisits(db, week)).pages).toHaveLength(10)
    expect((await readVisits(db, { ...week, top: 2 })).pages).toEqual([{ name: '/page-12', amount: 12 }, { name: '/page-11', amount: 11 }])
    expect((await readVisits(db, { ...week, top: 100 })).pages).toHaveLength(12)
  })

  it('ends today where the site is', async () => {
    await addDay(db, '2026-06-19', 1, 1)
    const { timeline } = await readVisits(db, { ...week, days: 1, timeZone: 'Pacific/Auckland' })
    expect(timeline).toEqual([{ day: '2026-06-19', views: 1, visits: 1 }])
  })

  it('says when the lists are estimates, which they only are on D1', async () => {
    await addDay(db, '2026-06-11', 1, 1, 90_000)
    await addDay(db, '2026-06-18', 1, 1, 10_000)
    expect((await readVisits(db, week)).estimated).toBe(false)
    await addDay(db, '2026-06-17', 1, 1, 10_001)
    expect((await readVisits(db, week)).estimated).toBe(name === 'D1')
  })

  it('takes a period of 400 days', async () => {
    const { timeline } = await readVisits(db, { ...week, days: 400 })
    expect([timeline.length, timeline[0]!.day]).toEqual([400, '2025-05-15'])
  })

  it('deletes the details before a day, and keeps that day and all totals', async () => {
    for (const day of ['2026-06-16', '2026-06-17', '2026-06-18']) {
      await addDay(db, day, 1, 1)
      for (const kind of ['page', 'source', 'search'] as const) await addDetail(db, kind, day, day, 1)
    }
    await forgetVisits(db, '2026-06-17')
    expect(await detailsOf(db)).toEqual(['page', 'search', 'source'].flatMap((kind) => [`${kind} 2026-06-17 1`, `${kind} 2026-06-18 1`]))
    expect(await daysOf(db)).toHaveLength(3)
  })

  it.each(['', 'tomorrow', '2026-06-31', '2026-6-1', '2026-06-18T00:00:00Z'])('deletes nothing for %j, which is no day', async (before) => {
    await addDetail(db, 'page', '2026-06-18', '/about', 1)
    await expect(forgetVisits(db, before)).rejects.toMatchObject({ field: 'before', publicError: { status: 422 } })
    expect(await detailsOf(db)).toHaveLength(1)
  })
})

it.each([
  ['days', { days: 0 }], ['days', { days: 401 }], ['days', { days: 1.5 }], ['days', { days: Number.NaN }],
  ['top', { top: 0 }], ['top', { top: 101 }], ['timeZone', { timeZone: 'Mars/Base' }], ['now', { now: new Date(Number.NaN) }],
])('refuses a wrong %s before it asks the database: %j', async (field, wrong) => {
  const untouched = new Proxy({}, { get() { throw new Error('nobody may ask the database') } }) as TestDb
  const error: unknown = await readVisits(untouched, { ...week, ...wrong }).catch((thrown: unknown) => thrown)
  expect(isVisitsValidationError(error) && error.field).toBe(field)
})
