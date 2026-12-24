import type { TransactionalDatabase } from '@openprim/db'
import { d1 as openprimD1, type PortableQuerier } from '@openprim/db/d1'
import { pglite } from '@openprim/db/pglite'
import { startD1 } from '@tooling/vitest-config/d1'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createMemoryTenancyStore, LastOwnerError, type TenancyStore } from '../index.js'
import { dbTenants, pushSchema, tenantSchema, type TenantSchema } from './index.js'

type Db = TransactionalDatabase<TenantSchema>
async function postgres() {
  const db = pglite(tenantSchema)
  return { db: db as Db, stop: () => db.$client.close() }
}
async function d1() {
  const { binding, stop } = await startD1()
  return { db: openprimD1(binding, tenantSchema) as unknown as Db, stop }
}
const memory = async () => ({ db: undefined, stop: async () => undefined })

describe.each([['Postgres', postgres], ['D1', d1], ['the memory', memory]] as const)('teams on %s', (_name, open) => {
  let db: Db | undefined, stop: () => Promise<void>, store: TenancyStore, id: string
  beforeAll(async () => {
    ({ db, stop } = await open())
    if (db) await pushSchema(db as PortableQuerier<TenantSchema>)
  }, 60_000)
  beforeEach(async () => {
    await db?.execute(sql`DELETE FROM tenancy_tenants`)
    store = db ? dbTenants(db) : createMemoryTenancyStore();
    ({ id } = await store.createTenant({ slug: 'acme', name: 'Acme', ownerId: 'ann' }))
    await store.addMember({ tenantId: id, userId: 'bob', roleKey: 'viewer', status: 'active' })
  })
  afterAll(async () => { await stop?.() })
  const rolesNow = async () => Object.fromEntries((await store.listMembers(id)).map(({ userId, roleKey }) => [userId, roleKey]))

  it('go to another member, and the owner stays with another role', async () => {
    await store.handOver!(id, 'ann', 'bob', { roleKey: 'viewer' })
    expect(await rolesNow()).toEqual({ ann: 'viewer', bob: 'owner' })
    expect((await store.getTenant(id))!.ownerId).toBe('bob')
    await expect(store.removeMember(id, 'bob')).rejects.toBeInstanceOf(LastOwnerError)
  })

  it('go to another member, and the owner leaves', async () => {
    await store.handOver!(id, 'ann', 'bob', { leave: true })
    expect(await rolesNow()).toEqual({ bob: 'owner' })
  })

  it('stay as they are when somebody else hands them over, or when the new owner is no active member', async () => {
    await store.addMember({ tenantId: id, userId: 'cat', roleKey: 'viewer', status: 'pending_approval' })
    await store.addMember({ tenantId: id, userId: 'dan', roleKey: 'viewer', status: 'active' })
    await store.freezeMember(id, 'dan')
    const other = await store.createTenant({ slug: 'other', name: 'Other', ownerId: 'eve' })
    for (const from of ['bob', 'eve', '']) await expect(store.handOver!(id, from, 'bob', { leave: true }), from).rejects.toMatchObject({ name: 'NotTheOwnerError' })
    for (const to of ['ann', 'cat', 'dan', 'eve', '']) await expect(store.handOver!(id, 'ann', to, { leave: true }), to).rejects.toMatchObject({ name: 'NotAMemberError' })
    await expect(store.handOver!('nowhere', 'ann', 'bob', { leave: true })).rejects.toMatchObject({ name: 'NotTheOwnerError' })
    expect(await rolesNow()).toEqual({ ann: 'owner', bob: 'viewer', cat: 'viewer', dan: 'viewer' })
    expect((await store.getTenant(other.id))!.ownerId).toBe('eve')
  })

  it('change a member only while they are what somebody saw', async () => {
    const seen = { roleKey: 'viewer', status: 'active' } as const
    await store.setMemberRole(id, 'bob', 'owner', seen)
    for (const change of [() => store.removeMember(id, 'bob', seen), () => store.freezeMember(id, 'bob', seen), () => store.setMemberRole(id, 'bob', 'editor', seen), () => store.setMemberRole(id, 'bob', 'owner', seen)]) {
      await expect(change()).rejects.toMatchObject({ name: 'MemberChangedError', publicError: { status: 409 } })
    }
    await expect(store.removeMember(id, 'ann', { roleKey: 'owner', status: 'frozen' })).rejects.toMatchObject({ name: 'MemberChangedError' })
    await store.freezeMember(id, 'bob')
    await expect(store.activateMember!(id, 'bob', 'frozen', seen)).rejects.toMatchObject({ name: 'MemberChangedError' })
    expect(await store.activateMember!(id, 'bob', 'frozen', { roleKey: 'owner' })).toMatchObject({ status: 'active' })
    expect(await rolesNow()).toEqual({ ann: 'owner', bob: 'owner' })
    await store.removeMember(id, 'bob', { roleKey: 'owner', status: 'active' })
    await expect(store.removeMember(id, 'ann', { roleKey: 'owner', status: 'active' })).rejects.toBeInstanceOf(LastOwnerError)
  })

  it('of a user are the active ones in which they are active, by name', async () => {
    const zoo = await store.createTenant({ slug: 'zoo', name: 'Zoo', ownerId: 'bob' })
    const closed = await store.createTenant({ slug: 'closed', name: 'Closed', ownerId: 'bob' })
    await store.suspendTenant(closed.id)
    const cold = await store.createTenant({ slug: 'cold', name: 'Cold', ownerId: 'eve' })
    await store.addMember({ tenantId: cold.id, userId: 'bob', roleKey: 'viewer', status: 'active' })
    await store.freezeMember(cold.id, 'bob')
    expect(await store.listTeamsOf!('bob')).toEqual([
      { id, slug: 'acme', name: 'Acme', ownerId: 'ann', roleKey: 'viewer' },
      { id: zoo.id, slug: 'zoo', name: 'Zoo', ownerId: 'bob', roleKey: 'owner' },
    ])
    expect(await store.listTeamsOf!('nobody')).toEqual([])
  })
})

describe('dbTenants in a transaction of the app', () => {
  let db: Db, stop: () => Promise<void>
  beforeAll(async () => {
    ({ db, stop } = await postgres())
    await pushSchema(db)
  }, 60_000)
  afterAll(async () => { await stop?.() })

  it('saves its changes together with those of the app, or none', async () => {
    const { id } = await dbTenants(db).createTenant({ slug: 'acme', name: 'Acme', ownerId: 'ann' })
    const change = (breaks: boolean) => db.transaction(async (tx) => {
      const store = dbTenants(tx)
      await store.addMember({ tenantId: id, userId: 'bob', roleKey: 'viewer', status: 'active' })
      await store.setMemberRole(id, 'bob', 'editor')
      await store.handOver!(id, 'ann', 'bob', { leave: true })
      if (breaks) throw new Error('something else went wrong')
    })
    await expect(change(true)).rejects.toThrow('something else went wrong')
    expect(await dbTenants(db).listMembers(id)).toEqual([{ tenantId: id, userId: 'ann', roleKey: 'owner', status: 'active' }])
    await change(false)
    expect(await dbTenants(db).listMembers(id)).toEqual([{ tenantId: id, userId: 'bob', roleKey: 'owner', status: 'active' }])
  })

  it.each(['repeatable read', 'serializable'] as const)('refuses the level %s, at which two owners could leave at once', async (isolationLevel) => {
    const { id } = await dbTenants(db).createTenant({ slug: isolationLevel.replace(' ', '-'), name: 'Level', ownerId: 'ann' })
    await dbTenants(db).addMember({ tenantId: id, userId: 'bob', roleKey: 'owner', status: 'active' })
    await expect(db.transaction((tx) => dbTenants(tx).removeMember(id, 'bob'), { isolationLevel })).rejects.toThrow('read committed')
    expect(await dbTenants(db).listMembers(id)).toHaveLength(2)
  })
})
