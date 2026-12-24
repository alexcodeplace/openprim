import { sha256 } from '@openprim/util/crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { pglite } from '@openprim/db/pglite'
import { d1 as openprimD1, type PortableQuerier } from '@openprim/db/d1'
import { startD1 } from '@tooling/vitest-config/d1'
import { apiKeys, apiKeysSchema, dbApiKeys, pushSchema, type ApiKeys } from './index.js'

type Db = ReturnType<typeof pglite<typeof apiKeysSchema>>
type Opened = { db: Db; stop: () => Promise<void> }

async function postgres(): Promise<Opened> {
  const db = pglite(apiKeysSchema)
  return { db, stop: () => db.$client.close() }
}

async function d1(): Promise<Opened> {
  const { binding, stop } = await startD1()
  return { db: openprimD1(binding, apiKeysSchema) as unknown as Db, stop }
}

describe.each([['Postgres', postgres], ['D1', d1]])('API keys on %s', (name, open) => {
  let opened: Opened
  let keys: ApiKeys
  const issue = (owner: string, expiresAt?: Date) => keys.issue({ owner, capabilities: ['orders.read'], expiresAt })

  beforeAll(async () => {
    opened = await open()
    await pushSchema(opened.db as PortableQuerier<typeof apiKeysSchema>)
    await pushSchema(opened.db as PortableQuerier<typeof apiKeysSchema>) // can run again
    keys = dbApiKeys(opened.db)
  }, 60_000)
  beforeEach(async () => { await opened.db.execute(sql`DELETE FROM api_keys`) })
  afterAll(async () => opened?.stop())

  it('shows a key once, keeps only the hash of its secret, and says whose it is', async () => {
    const { id, key } = await keys.issue({ owner: 'acme', capabilities: ['orders.read', 'orders.write'] })
    const [prefix, secret] = key.split('.')
    const [row] = await opened.db.select().from(apiKeys).where(eq(apiKeys.id, id))
    expect(row).toMatchObject({ prefix, secretHash: await sha256(secret!), expiresAt: null, revokedAt: null })
    expect(await keys.verify(key)).toEqual({ id, owner: 'acme', capabilities: ['orders.read', 'orders.write'] })
  })

  it('has a name if its owner wants one, so that they know later which one to revoke', async () => {
    const { id, key } = await keys.issue({ owner: 'acme', name: ' Backup ', capabilities: ['orders.read'] })
    await issue('acme')
    expect((await keys.list({ owner: 'acme' })).items.find((each) => each.id === id)).toMatchObject({ name: 'Backup', capabilities: ['orders.read'] })
    expect((await keys.list({ owner: 'acme' })).items.filter((each) => 'name' in each)).toHaveLength(1)
    expect(await keys.verify(key)).toEqual({ id, owner: 'acme', capabilities: ['orders.read'] })
    for (const name of ['', '  ', 'x'.repeat(101)]) await expect(keys.issue({ owner: 'acme', name, capabilities: [] })).rejects.toThrow('the name of a key')
  })

  it('may do nothing when its capabilities can not be read', async () => {
    const { key } = await issue('acme')
    for (const broken of ['{"name":"x"}', '{"capabilities":["orders.read"]}', '{"name":"x","capabilities":"orders.read"}', '["orders.read",1]', 'null', '1', '']) {
      await opened.db.update(apiKeys).set({ scopes: broken })
      expect(await keys.verify(key), broken).toBeNull()
      expect((await keys.list()).items[0]!.capabilities, broken).toEqual([])
    }
  })

  it('takes a key that an earlier version saved', async () => {
    await opened.db.insert(apiKeys).values({
      id: 'old', prefix: 'prefix', secretHash: await sha256('secret'), owner: 'acme', scopes: '["orders.read"]', createdAt: new Date(), lastUsedAt: null, revokedAt: null, expiresAt: null,
    })
    expect(await keys.verify('prefix.secret')).toEqual({ id: 'old', owner: 'acme', capabilities: ['orders.read'] })
  })

  it('knows no key that is wrong, revoked or too old', async () => {
    const { id, key } = await issue('acme')
    const [prefix, secret] = key.split('.')
    const old = await issue('acme', new Date(Date.now() - 1000))
    for (const wrong of ['', '.', 'x', prefix!, `${prefix}.`, `${prefix}.wrong`, `other.${secret}`, `${key}.x`, `${key}x`, old.key]) expect(await keys.verify(wrong)).toBeNull()
    for (const missing of [undefined, null]) expect(await keys.verify(missing as never)).toBeNull()
    expect(await keys.revoke({ id, owner: 'acme' })).toBe(true)
    expect(await keys.verify(key)).toBeNull()
  })

  it.runIf(name === 'D1')('takes a date that can not be read for one that is over', async () => {
    const { key } = await issue('acme', new Date(Date.now() + 60_000))
    expect(await keys.verify(key)).not.toBeNull()
    await opened.db.execute(sql`UPDATE api_keys SET expires_at = 'tomorrow'`)
    expect(await keys.verify(key)).toBeNull()
  })

  it('revokes one key or all keys of an owner, and never those of somebody else', async () => {
    const [first, second, other] = [await issue('ann'), await issue('ann'), await issue('bob')]
    expect(await keys.revoke({ id: first.id, owner: 'bob' })).toBe(false)
    expect(await keys.revoke({ id: first.id, owner: 'ann' })).toBe(true)
    expect(await keys.revoke({ id: first.id, owner: 'ann' })).toBe(false)
    expect(await keys.verify(second.key)).not.toBeNull()
    await keys.revokeAll('ann')
    expect(await keys.verify(second.key)).toBeNull()
    expect(await keys.verify(other.key)).toMatchObject({ owner: 'bob' })
  })

  it('lists the keys of one owner or of everybody, page by page, without revoked ones and without secrets', async () => {
    const ids = [(await issue('ann')).id, (await issue('ann')).id, (await issue('bob')).id]
    await keys.revoke({ id: (await issue('ann')).id, owner: 'ann' })
    const { items, nextCursor } = await keys.list({ owner: 'ann' })
    expect(items.map(({ id }) => id).sort()).toEqual(ids.slice(0, 2).sort())
    expect(items[0]).toEqual({ id: expect.any(String), owner: 'ann', capabilities: ['orders.read'], createdAt: expect.any(Date), expiresAt: null, lastUsedAt: null })
    expect(nextCursor).toBeNull()
    const first = await keys.list({ limit: 2 })
    const second = await keys.list({ limit: 2, cursor: first.nextCursor })
    expect([...first.items, ...second.items].map(({ id }) => id).sort()).toEqual([...ids].sort())
    expect(second.nextCursor).toBeNull()
  })

  it('notes when a key was used, at most once an hour', async () => {
    const { key } = await issue('ann')
    const used = async () => (await keys.list()).items[0]!.lastUsedAt
    await keys.verify(key)
    const first = await used()
    expect(first).toBeInstanceOf(Date)
    await keys.verify(key)
    expect(await used()).toEqual(first)
  })

  it('refuses the key of an owner who is not active, and passes an error on', async () => {
    const { key } = await issue('ann')
    const verify = (isOwnerActive: (owner: string) => boolean | Promise<boolean>) => dbApiKeys(opened.db, { isOwnerActive }).verify(key)
    expect(await verify((owner) => owner === 'ann')).not.toBeNull()
    expect(await verify(async () => false)).toBeNull()
    await expect(verify(() => { throw new Error('directory down') })).rejects.toThrow('directory down')
  })

  it('needs an owner and capabilities with a name', async () => {
    await expect(keys.issue({ owner: ' ', capabilities: [] })).rejects.toThrow('owner must not be empty')
    await expect(keys.issue({ owner: 'ann', capabilities: [''] })).rejects.toThrow('a capability must not be empty')
  })
})
