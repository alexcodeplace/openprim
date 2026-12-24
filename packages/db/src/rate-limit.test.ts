import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { startD1 } from '@tooling/vitest-config/d1'
import { createPgliteClient } from './postgres/pglite.js'
import { dbRateLimit, pushSchema, rateLimits, rateLimitSchema } from './rate-limit.js'
import { createD1Client, type PortableQuerier } from './sqlite/d1.js'

type Db = ReturnType<typeof createPgliteClient<typeof rateLimitSchema>>

async function postgres() {
  const db = createPgliteClient({ schema: rateLimitSchema })
  return { db, stop: () => db.$client.close() }
}
async function d1() {
  const { binding, stop } = await startD1()
  return { db: createD1Client(binding, { schema: rateLimitSchema }) as unknown as Db, stop }
}

describe.each([['Postgres', postgres], ['D1', d1]] as const)('dbRateLimit on %s', (_name, open) => {
  let db: Db
  let stop: (() => Promise<void>) | undefined
  const answers = async (limit: ReturnType<typeof dbRateLimit>, ...keys: string[]) => {
    const all: boolean[] = []
    for (const key of keys) all.push((await limit.limit({ key })).success)
    return all
  }
  const later = (seconds: number) => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + seconds * 1000 })

  beforeAll(async () => {
    ({ db, stop } = await open())
    await pushSchema(db as PortableQuerier<typeof rateLimitSchema>)
    await pushSchema(db as PortableQuerier<typeof rateLimitSchema>) // can run again
  }, 60_000)
  beforeEach(async () => {
    await db.delete(rateLimits)
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
  })
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })
  afterAll(async () => stop?.())

  it('lets each key try so many times, and again when the time since the first attempt is over', async () => {
    const limit = dbRateLimit(db, { name: 'sign-in', limit: 2, seconds: 60 })
    expect(await answers(limit, 'ann', 'ann', 'ann', 'bob', 'ann')).toEqual([true, true, false, true, false])
    later(59)
    expect(await answers(limit, 'ann')).toEqual([false]) // refused attempts do not make it longer
    later(2)
    expect(await answers(limit, 'ann', 'ann', 'ann')).toEqual([true, true, false])
  })

  it('counts each name for itself, and keeps no key in plain text', async () => {
    const [one, two] = ['sign-in', 'contact'].map((name) => dbRateLimit(db, { name, limit: 1, seconds: 60 }))
    expect(await answers(one!, 'ann@example.com', 'ann@example.com')).toEqual([true, false])
    expect(await answers(two!, 'ann@example.com')).toEqual([true])
    const rows = await db.select().from(rateLimits)
    expect(rows).toHaveLength(2)
    expect(rows.every(({ id }) => /^[0-9a-f]{64}$/.test(id))).toBe(true)
  })

  it('counts attempts at the same moment one by one', async () => {
    const limit = dbRateLimit(db, { name: 'sign-in', limit: 3, seconds: 60 })
    const all = await Promise.all(Array.from({ length: 10 }, () => limit.limit({ key: 'ann' })))
    expect(all.filter(({ success }) => success)).toHaveLength(3)
  })

  it('deletes now and then what is over', async () => {
    const limit = dbRateLimit(db, { name: 'sign-in', limit: 1, seconds: 60 })
    await answers(limit, 'ann', 'bob')
    later(61)
    vi.mocked(Math.random).mockReturnValue(0)
    expect(await answers(limit, 'cat')).toEqual([true])
    expect(await db.select().from(rateLimits)).toHaveLength(1)
  })

  it('lets nobody wait for a time that a wrong clock has set', async () => {
    const limit = dbRateLimit(db, { name: 'sign-in', limit: 1, seconds: 60 })
    const now = Date.now()
    later(24 * 60 * 60)
    expect(await answers(limit, 'ann', 'ann')).toEqual([true, false])
    vi.useFakeTimers({ toFake: ['Date'], now })
    expect(await answers(limit, 'ann', 'ann')).toEqual([true, false])
  })

  it('counts an attempt also when the cleaning fails, and throws when the counting does', async () => {
    const options = { name: 'sign-in', limit: 1, seconds: 60 }
    const away = async () => { throw new Error('away') }
    vi.mocked(Math.random).mockReturnValue(0)
    const cannotDelete = Object.create(db, { delete: { value: () => ({ where: away }) } }) as Db
    expect(await answers(dbRateLimit(cannotDelete, options), 'ann', 'ann')).toEqual([true, false])
    const cannotInsert = Object.create(db, { insert: { value: () => ({ values: () => ({ onConflictDoUpdate: () => ({ returning: away }) }) }) } }) as Db
    await expect(dbRateLimit(cannotInsert, options).limit({ key: 'bob' })).rejects.toThrow('away')
  })

  it.each([{ name: ' ' }, { limit: 0 }, { limit: 1.5 }, { limit: Number.NaN }, { seconds: 0 }, { seconds: Number.NaN }])('refuses %j', (wrong) => {
    expect(() => dbRateLimit(db, { name: 'sign-in', limit: 1, seconds: 60, ...wrong })).toThrow(TypeError)
  })
})
