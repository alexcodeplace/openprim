import type { PostgresTransaction, TransactionalDatabase } from '@openprim/db'
import { createPgliteClient } from '@openprim/db/pglite'
import { createD1Client } from '@openprim/db/sqlite/d1'
import { startD1 } from '@tooling/vitest-config/d1'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCustomEngine } from './engine-custom/engine.js'
import { customAuthSchema, pushSchema as pushEngineSchema } from './engine-custom/index.js'
import { authLinks, dbLinks, linksSchema, pushSchema, type LinksDb } from './links.js'

async function postgres() {
  const db = createPgliteClient({ schema: linksSchema })
  return { db: db as LinksDb, stop: async () => { await db.$client.close() } }
}
async function d1() {
  const { binding, stop } = await startD1()
  return { db: createD1Client(binding, { schema: linksSchema }) as LinksDb, stop }
}

describe.each([['PostgreSQL', postgres], ['D1', d1]] as const)('a link that works once, on %s', (name, start) => {
  let db: LinksDb
  let stop: () => Promise<void>
  beforeAll(async () => {
    ({ db, stop } = await start())
    await pushSchema(db)
    await pushSchema(db) // can run again
  }, 60_000)
  const rows = () => (db as TransactionalDatabase<typeof linksSchema>).select().from(authLinks)
  beforeEach(async () => { await (db as TransactionalDatabase<typeof linksSchema>).delete(authLinks) })
  afterEach(() => { vi.useRealTimers() })
  afterAll(() => stop())

  it('says whose it was, once, and only for its purpose', async () => {
    const links = dbLinks(db)
    const secret = await links.issue(db, { purpose: 'reset', userId: 'ann', minutes: 30 })
    expect(await links.works({ purpose: 'reset', secret })).toBe(true)
    expect(await links.works({ purpose: 'invite', secret })).toBe(false)
    expect(await links.use(db, { purpose: 'invite', secret })).toBeNull()
    const clicks = await Promise.all([links.use(db, { purpose: 'reset', secret }), links.use(db, { purpose: 'reset', secret })])
    expect(clicks.sort()).toEqual(['ann', null])
    expect(await links.works({ purpose: 'reset', secret })).toBe(false)
  })

  it('ends when there is a newer one for the same purpose, and leaves the others alone', async () => {
    const links = dbLinks(db)
    const old = await links.issue(db, { purpose: 'reset', userId: 'ann', minutes: 30 })
    const invite = await links.issue(db, { purpose: 'invite', userId: 'ann', minutes: 30 })
    const bob = await links.issue(db, { purpose: 'reset', userId: 'bob', minutes: 30 })
    const fresh = await links.issue(db, { purpose: 'reset', userId: 'ann', minutes: 30 })
    expect(await links.use(db, { purpose: 'reset', secret: old })).toBeNull()
    expect(await links.use(db, { purpose: 'reset', secret: fresh })).toBe('ann')
    expect(await links.use(db, { purpose: 'invite', secret: invite })).toBe('ann')
    expect(await links.use(db, { purpose: 'reset', secret: bob })).toBe('bob')
  })

  it('ends after its minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-24T12:00:00Z') })
    const links = dbLinks(db)
    const secret = await links.issue(db, { purpose: 'reset', userId: 'ann', minutes: 30 })
    vi.setSystemTime(Date.parse('2026-12-24T12:29:59Z'))
    expect(await links.works({ purpose: 'reset', secret })).toBe(true)
    vi.setSystemTime(Date.parse('2026-12-24T12:30:00Z'))
    expect(await links.works({ purpose: 'reset', secret })).toBe(false)
    expect(await links.use(db, { purpose: 'reset', secret })).toBeNull()
  })

  it('ends for one user when you say so', async () => {
    const links = dbLinks(db)
    await links.issue(db, { purpose: 'reset', userId: 'ann', minutes: 30 })
    await links.issue(db, { purpose: 'invite', userId: 'ann', minutes: 30 })
    await links.issue(db, { purpose: 'reset', userId: 'bob', minutes: 30 })
    await links.end(db, 'ann')
    expect((await rows()).map(({ userId }) => userId)).toEqual(['bob'])
  })

  it('keeps no secret, and takes nothing that is none', async () => {
    const links = dbLinks(db)
    const secret = await links.issue(db, { purpose: 'reset', userId: 'ann', minutes: 30 })
    expect(secret).toMatch(/^[\w-]{43}$/)
    expect(JSON.stringify(await rows())).not.toContain(secret)
    for (const wrong of ['', null, undefined, 'x', `${secret}x`, [secret] as never]) {
      expect(await links.works({ purpose: 'reset', secret: wrong })).toBe(false)
      expect(await links.use(db, { purpose: 'reset', secret: wrong })).toBeNull()
    }
    for (const minutes of [0, -1, NaN, Infinity]) await expect(links.issue(db, { purpose: 'reset', userId: 'ann', minutes })).rejects.toBeInstanceOf(RangeError)
    await expect(links.issue(db, { purpose: 'reset', userId: '', minutes: 1 })).rejects.toBeInstanceOf(TypeError)
    expect(await links.use(db, { purpose: 'reset', secret })).toBe('ann')
  })

  it.runIf(name === 'PostgreSQL')('is not used up when your own change is not saved', async () => {
    const links = dbLinks(db)
    const secret = await links.issue(db, { purpose: 'reset', userId: 'ann', minutes: 30 })
    await expect((db as TransactionalDatabase<typeof linksSchema>).transaction(async (tx) => {
      expect(await links.use(tx, { purpose: 'reset', secret })).toBe('ann')
      throw new Error('the new password was not saved')
    })).rejects.toThrow('not saved')
    expect(await links.use(db, { purpose: 'reset', secret })).toBe('ann')
  })
})

it('is used up together with the new password, in one transaction that also ends the other links', async () => {
  const schema = { ...customAuthSchema, ...linksSchema }
  type S = typeof schema
  const db = createPgliteClient({ schema })
  await pushEngineSchema(db)
  await pushSchema(db)
  const links = dbLinks<S>(db)
  const engine = (on: TransactionalDatabase<S> | PostgresTransaction<S>) => createCustomEngine<S>({
    db: on, jwtSecrets: ['fixture-only signing key'], pepper: { currentVersion: 'v1', secrets: { v1: 'fixture-only pepper' } },
    endTokens: (tx, userId) => links.end(tx, userId),
  })
  const { userId } = await engine(db).createUser({ email: 'ann@example.com', password: 'old' })
  const secret = await links.issue(db, { purpose: 'reset', userId, minutes: 30 })
  const invite = await links.issue(db, { purpose: 'invite', userId, minutes: 30 })
  const reset = (fail: boolean) => db.transaction(async (tx) => {
    const found = await links.use(tx, { purpose: 'reset', secret })
    if (found) await engine(tx).setPassword(found, 'new')
    if (fail) throw new Error('something else went wrong')
  })

  await expect(reset(true)).rejects.toThrow('something else went wrong')
  expect(await links.works({ purpose: 'reset', secret })).toBe(true)
  await expect(engine(db).signIn({ email: 'ann@example.com', password: 'old' })).resolves.toMatchObject({ principal: { userId } })

  await reset(false)
  expect(await links.works({ purpose: 'reset', secret })).toBe(false)
  expect(await links.works({ purpose: 'invite', secret: invite })).toBe(false)
  await expect(engine(db).signIn({ email: 'ann@example.com', password: 'new' })).resolves.toMatchObject({ principal: { userId } })
  await db.$client.close()
})
