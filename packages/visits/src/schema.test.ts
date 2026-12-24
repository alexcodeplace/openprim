import { startD1 } from '@tooling/vitest-config/d1'
import { d1 } from '@openprim/db/d1'
import { afterAll, describe, expect, it } from 'vitest'
import { pushSchema, visitsCounts, visitsD1Sql, visitsDays, visitsSchema } from './schema.js'
import { bothDatabases, daysOf, detailsOf, type TestDb } from './test-kit.js'

const day = { day: '2026-12-24', views: 2, visits: 1, details: 1 }
const detail = { kind: 'page', day: '2026-12-24', name: '/about', amount: 2 } as const

describe.each(await bothDatabases())('the tables on %s', (_name, { db, teardown }) => {
  afterAll(() => teardown())

  it('are made once, also when several servers start at the same moment', async () => {
    await Promise.all([pushSchema(db), pushSchema(db), pushSchema(db)])
    await db.insert(visitsDays).values(day)
    await db.insert(visitsCounts).values(detail)
    await pushSchema(db)
    expect(await daysOf(db)).toEqual([day])
    expect(await detailsOf(db)).toEqual(['page /about 2'])
  })

  it('hold one row for each day, and one for each name of a day', async () => {
    await expect(db.insert(visitsDays).values(day)).rejects.toThrow()
    await expect(db.insert(visitsCounts).values(detail)).rejects.toThrow()
    await db.insert(visitsCounts).values([{ ...detail, kind: 'search' }, { ...detail, day: '2026-12-25' }])
    expect(await db.select().from(visitsCounts)).toHaveLength(3)
  })
})

it('gives the statements for a migration file of D1', async () => {
  const { binding, stop } = await startD1(visitsD1Sql())
  try {
    const db = d1(binding, visitsSchema) as unknown as TestDb
    await db.insert(visitsDays).values(day)
    await db.insert(visitsCounts).values(detail)
    expect([await daysOf(db), await detailsOf(db)]).toEqual([[day], ['page /about 2']])
  } finally {
    await stop()
  }
})
