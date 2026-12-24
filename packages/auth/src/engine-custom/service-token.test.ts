import { sha256 } from '@openprim/util/crypto'
import { eq, sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import { pushSchema } from './migrate.js'
import { customAuthSchema } from './schema.js'
import { serviceKeys, type ServiceKeys } from './service-token.js'

const { serviceTokens } = customAuthSchema
let db: ReturnType<typeof createPgliteClient<typeof customAuthSchema>>
let keys: ServiceKeys

beforeEach(async () => {
  db = createPgliteClient({ schema: customAuthSchema })
  await pushSchema(db)
  for (const id of ['ann', 'bob']) {
    await db.execute(sql`INSERT INTO auth_users (id, email, roles, created_at) VALUES (${id}, ${id + '@example.com'}, '["admin"]', now())`)
  }
  keys = serviceKeys(db, customAuthSchema)
})

const row = async (id: string) => (await db.select().from(serviceTokens).where(eq(serviceTokens.id, id)))[0]!

describe('keys for scripts', () => {
  it('shows a key once and keeps only its hash', async () => {
    const { id, key } = await keys.issue({ userId: 'ann', label: 'agent' })
    expect(key).toMatch(/^[\w-]{40,}$/) // without dots, so it is never taken for a session token
    expect(await row(id)).toMatchObject({ userId: 'ann', label: 'agent', tokenHash: await sha256(key), status: 'active', expiresAt: null })
    const expiresAt = new Date('2999-01-01T00:00:00Z')
    expect(await row((await keys.issue({ userId: 'ann', label: 'ci', expiresAt })).id)).toMatchObject({ expiresAt })
  })

  it('says whose key it is, with the roles that they have now', async () => {
    const { id, key } = await keys.issue({ userId: 'ann', label: 'agent' })
    expect(await keys.verify(key)).toEqual({ userId: 'ann', sessionId: `svc:${id}`, roles: ['admin'] })
    await db.execute(sql`UPDATE auth_users SET roles = '["viewer"]', session_version = session_version + 1`)
    expect(await keys.verify(key)).toMatchObject({ roles: ['viewer'] })
  })

  it('knows no key that is made up, revoked, too old, or of somebody who is disabled', async () => {
    const [revoked, old, off] = [
      await keys.issue({ userId: 'ann', label: 'revoked' }),
      await keys.issue({ userId: 'ann', label: 'old', expiresAt: new Date(Date.now() - 1) }),
      await keys.issue({ userId: 'bob', label: 'off' }),
    ]
    await keys.revoke({ id: revoked.id, userId: 'ann' })
    await db.execute(sql`UPDATE auth_users SET status = 'disabled' WHERE id = 'bob'`)
    for (const key of ['made up', revoked.key, old.key, off.key, undefined as never, null as never]) expect(await keys.verify(key)).toBeNull()
  })

  it('notes when it was used, at most once an hour', async () => {
    const { id, key } = await keys.issue({ userId: 'ann', label: 'agent' })
    await keys.verify(key)
    const { lastUsedAt } = await row(id)
    expect(lastUsedAt).toBeInstanceOf(Date)
    await keys.verify(key)
    expect((await row(id)).lastUsedAt).toEqual(lastUsedAt)
  })

  it('revokes one key of this user, once', async () => {
    const [one, two] = [await keys.issue({ userId: 'ann', label: 'one' }), await keys.issue({ userId: 'ann', label: 'two' })]
    expect(await keys.revoke({ id: one.id, userId: 'bob' })).toBe(false)
    expect(await keys.verify(one.key)).not.toBeNull()
    expect(await keys.revoke({ id: one.id, userId: 'ann' })).toBe(true)
    expect(await keys.revoke({ id: one.id, userId: 'ann' })).toBe(false)
    expect(await keys.verify(one.key)).toBeNull()
    expect(await keys.verify(two.key)).not.toBeNull()
  })

  it('lists the keys of one user or of everybody, page by page, without revoked ones and without hashes', async () => {
    const issued: string[] = []
    for (const userId of ['ann', 'ann', 'bob']) issued.push((await keys.issue({ userId, label: userId })).id)
    const gone = await keys.issue({ userId: 'ann', label: 'gone' })
    await keys.revoke({ id: gone.id, userId: 'ann' })

    const { items, nextCursor } = await keys.list({ userId: 'ann' })
    expect(items.map(({ id }) => id).sort()).toEqual(issued.slice(0, 2).sort())
    expect(items[0]).toEqual({ id: expect.any(String), userId: 'ann', label: 'ann', createdAt: expect.any(Date), expiresAt: null, lastUsedAt: null })
    expect(nextCursor).toBeNull()

    const first = await keys.list({ limit: 2 })
    const second = await keys.list({ limit: 2, cursor: first.nextCursor })
    expect([...first.items, ...second.items].map(({ id }) => id).sort()).toEqual([...issued].sort())
    expect(second.nextCursor).toBeNull()
  })
})
