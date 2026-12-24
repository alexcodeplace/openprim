import { describe, expect, it } from 'vitest'
import {
  createMemoryTenancyStore,
  createTenancy,
  LastOwnerError,
  MembershipFrozenError,
  NotAMemberError,
  type IsolationAdapter,
  type RbacAdapter,
  type ScopedQuerier,
} from './index.js'

function stubIsolation(): IsolationAdapter & { calls: Array<{ tenantId: string }> } {
  const calls: Array<{ tenantId: string }> = []
  return {
    calls,
    scopeQuerier(q, tenantId) {
      calls.push({ tenantId })
      return q as unknown as ScopedQuerier
    },
  }
}

function stubRbac(caps: string[] = []): RbacAdapter {
  return {
    resolveCapabilities: async () => caps,
  }
}

describe('roles', () => {
  it('can be a plain map, and a role that is not in it gives nothing', async () => {
    const store = createMemoryTenancyStore()
    const tenancy = createTenancy({ store, roles: { editor: ['tasks:write'] } })
    const tenant = await tenancy.createTenant({ slug: 'acme', name: 'Acme', ownerId: 'owner-1' })
    for (const [userId, roleKey, allowed] of [['a', 'editor', ['tasks:write']], ['b', 'admin', []], ['c', 'constructor', []], ['d', '__proto__', []]] as const) {
      await tenancy.addMember({ tenantId: tenant.id, userId, roleKey, status: 'active' })
      expect((await tenancy.actor(tenant.id, userId)).capabilities).toEqual(allowed)
    }
  })

  it('can be an adapter', async () => {
    const tenancy = createTenancy({ store: createMemoryTenancyStore(), roles: stubRbac(['tasks:read']) })
    const tenant = await tenancy.createTenant({ slug: 'acme', name: 'Acme', ownerId: 'owner-1' })
    await tenancy.addMember({ tenantId: tenant.id, userId: 'a', roleKey: 'any', status: 'active' })
    expect((await tenancy.actor(tenant.id, 'a')).capabilities).toEqual(['tasks:read'])
  })
})

describe('actor', () => {
  it('is what every package takes as the one who does something', async () => {
    const teams = createTenancy({ store: createMemoryTenancyStore(), roles: { owner: ['orders.manage'] } })
    const { id } = await teams.createTenant({ slug: 'acme', name: 'Acme', ownerId: 'ann' })
    expect(await teams.actor(id, 'ann')).toEqual({ userId: 'ann', tenantId: id, capabilities: ['orders.manage'] })
    expect(await teams.actor(id, 'eve')).toEqual({ userId: 'eve', tenantId: id, capabilities: [] })
  })

  it('returns [] for unknown user without throwing', async () => {
    const tenancy = createTenancy({
      store: createMemoryTenancyStore(),
      isolation: stubIsolation(),
      roles: stubRbac(['tasks:read']),
    })
    const tenant = await tenancy.createTenant({
      slug: 'acme',
      name: 'Acme',
      ownerId: 'owner-1',
    })
    expect((await tenancy.actor(tenant.id, 'ghost')).capabilities).toEqual([])
  })

  it('returns [] for unknown tenant without throwing', async () => {
    const tenancy = createTenancy({
      store: createMemoryTenancyStore(),
      isolation: stubIsolation(),
      roles: stubRbac(['tasks:read']),
    })
    expect((await tenancy.actor('missing-tenant', 'user-1')).capabilities).toEqual([])
  })

  it('returns [] for frozen membership (revocation honoured)', async () => {
    const store = createMemoryTenancyStore()
    const tenancy = createTenancy({
      store,
      isolation: stubIsolation(),
      roles: stubRbac(['tasks:read']),
    })
    const tenant = await tenancy.createTenant({
      slug: 'acme',
      name: 'Acme',
      ownerId: 'owner-1',
    })
    await store.addMember({
      tenantId: tenant.id,
      userId: 'user-1',
      roleKey: 'ADMIN',
      status: 'frozen',
    })
    expect((await tenancy.actor(tenant.id, 'user-1')).capabilities).toEqual([])
  })

  it('returns [] for suspended tenant without throwing', async () => {
    const store = createMemoryTenancyStore()
    const tenancy = createTenancy({
      store,
      isolation: stubIsolation(),
      roles: stubRbac(['tasks:read']),
    })
    const tenant = await tenancy.createTenant({
      slug: 'acme',
      name: 'Acme',
      ownerId: 'owner-1',
    })
    await store.addMember({
      tenantId: tenant.id,
      userId: 'user-1',
      roleKey: 'ADMIN',
      status: 'active',
    })
    await tenancy.suspendTenant(tenant.id)
    expect((await tenancy.actor(tenant.id, 'user-1')).capabilities).toEqual([])
  })
})

describe('can', () => {
  it('answers for one permission, with the team first', async () => {
    const teams = createTenancy({ store: createMemoryTenancyStore(), roles: { owner: ['projects:write', 'projects:read'], viewer: ['projects:read'] } })
    const { id } = await teams.createTenant({ slug: 'acme', name: 'Acme', ownerId: 'ann' })
    await teams.addMember({ tenantId: id, userId: 'bob', roleKey: 'viewer', status: 'active' })
    expect(await teams.can(id, 'ann', 'projects:write')).toBe(true)
    expect(await teams.can(id, 'bob', 'projects:read')).toBe(true)
    for (const [userId, permission] of [['bob', 'projects:write'], ['bob', 'projects'], ['bob', ''], ['eve', 'projects:read']] as const) {
      expect(await teams.can(id, userId, permission)).toBe(false)
    }
    expect(await teams.can('ann', id, 'projects:write')).toBe(false)
    await teams.freezeMember(id, 'bob')
    expect(await teams.can(id, 'bob', 'projects:read')).toBe(false)
    await teams.suspendTenant(id)
    expect(await teams.can(id, 'ann', 'projects:read')).toBe(false)
  })
})

describe('the owner of a new team', () => {
  const roles = { owner: ['tasks:write'], boss: ['tasks:all'], viewer: ['tasks:read'] }

  it('is its first member and can do what an owner can', async () => {
    const tenancy = createTenancy({ store: createMemoryTenancyStore(), roles })
    const acme = await tenancy.createTenant({ slug: 'acme', name: 'Acme', ownerId: 'ann' })
    const other = await tenancy.createTenant({ slug: 'other', name: 'Other', ownerId: 'eve' })
    expect((await tenancy.actor(acme.id, 'ann')).capabilities).toEqual(['tasks:write'])
    expect((await tenancy.actor(other.id, 'ann')).capabilities).toEqual([])
    expect(await tenancy.listMembers(acme.id)).toEqual([{ tenantId: acme.id, userId: 'ann', roleKey: 'owner', status: 'active' }])
  })

  it('has the role you name, and another one after you add the owner yourself', async () => {
    const tenancy = createTenancy({ store: createMemoryTenancyStore({ ownerRole: 'boss' }), roles })
    const acme = await tenancy.createTenant({ slug: 'acme', name: 'Acme', ownerId: 'ann' })
    expect((await tenancy.actor(acme.id, 'ann')).capabilities).toEqual(['tasks:all'])
    await tenancy.addMember({ tenantId: acme.id, userId: 'ann', roleKey: 'viewer', status: 'active' })
    expect((await tenancy.actor(acme.id, 'ann')).capabilities).toEqual(['tasks:read'])
    expect(await tenancy.listMembers(acme.id)).toHaveLength(1)
  })

  it.each(['', ' ', undefined as never, null as never])('is somebody: a team can not be created for %j', async (ownerId) => {
    const store = createMemoryTenancyStore()
    await expect(createTenancy({ store, roles }).createTenant({ slug: 'acme', name: 'Acme', ownerId })).rejects.toThrow('ownerId must not be empty')
    expect(await store.getTenantBySlug('acme')).toBeNull()
  })

  it('can do nothing in a team that is not active yet', async () => {
    const tenancy = createTenancy({ store: createMemoryTenancyStore(), roles })
    const acme = await tenancy.createTenant({ slug: 'acme', name: 'Acme', ownerId: 'ann', status: 'pending' })
    expect((await tenancy.actor(acme.id, 'ann')).capabilities).toEqual([])
  })
})

describe('members of the memory store', () => {
  const start = async () => {
    const teams = createTenancy({ store: createMemoryTenancyStore(), roles: { owner: ['members:manage'], viewer: ['tasks:read'] } })
    const { id } = await teams.createTenant({ slug: 'acme', name: 'Acme', ownerId: 'ann' })
    return { teams, id }
  }

  it('are let in by an approval, which never brings a frozen member back', async () => {
    const { teams, id } = await start()
    await teams.addMember({ tenantId: id, userId: 'bob', roleKey: 'viewer', status: 'pending_approval' })
    expect(await teams.unfreezeMember(id, 'bob')).toMatchObject({ status: 'pending_approval' })
    expect(await teams.approveMember(id, 'bob')).toMatchObject({ roleKey: 'viewer', status: 'active' })
    expect(await teams.approveMember(id, 'bob')).toMatchObject({ status: 'active' })
    expect((await teams.actor(id, 'bob')).capabilities).toEqual(['tasks:read'])
    await teams.freezeMember(id, 'bob')
    await expect(teams.approveMember(id, 'bob')).rejects.toBeInstanceOf(MembershipFrozenError)
    expect((await teams.actor(id, 'bob')).capabilities).toEqual([])
    expect(await teams.unfreezeMember(id, 'bob')).toMatchObject({ status: 'active' })
    for (const letIn of [teams.approveMember, teams.unfreezeMember]) await expect(letIn(id, 'nobody')).rejects.toBeInstanceOf(NotAMemberError)
  })

  it('get back what they were when they are unfrozen, so an invited one still waits for an approval', async () => {
    const { teams, id } = await start()
    await teams.addMember({ tenantId: id, userId: 'bob', roleKey: 'viewer', status: 'pending_approval' })
    await teams.freezeMember(id, 'bob')
    expect(await teams.freezeMember(id, 'bob')).toEqual({ tenantId: id, userId: 'bob', roleKey: 'viewer', status: 'frozen' }) // a second click
    await teams.setMemberRole(id, 'bob', 'owner')
    expect(await teams.unfreezeMember(id, 'bob')).toEqual({ tenantId: id, userId: 'bob', roleKey: 'owner', status: 'pending_approval' })
    expect((await teams.actor(id, 'bob')).capabilities).toEqual([])
    expect(await teams.approveMember(id, 'bob')).toMatchObject({ status: 'active' })

    await teams.freezeMember(id, 'bob')
    expect(await teams.unfreezeMember(id, 'bob')).toMatchObject({ status: 'active' })
    // Out and invited again: what was before is forgotten.
    await teams.freezeMember(id, 'bob')
    await teams.removeMember(id, 'bob')
    await teams.addMember({ tenantId: id, userId: 'bob', roleKey: 'viewer', status: 'pending_approval' })
    await teams.freezeMember(id, 'bob')
    expect(await teams.unfreezeMember(id, 'bob')).toMatchObject({ status: 'pending_approval' })
  })

  it('include an active owner at all times', async () => {
    const { teams, id } = await start()
    await teams.addMember({ tenantId: id, userId: 'bob', roleKey: 'owner', status: 'pending_approval' })
    for (const leave of [() => teams.removeMember(id, 'ann'), () => teams.freezeMember(id, 'ann'), () => teams.setMemberRole(id, 'ann', 'viewer')]) {
      await expect(leave()).rejects.toBeInstanceOf(LastOwnerError)
    }
    expect(await teams.setMemberRole(id, 'ann', 'owner')).toMatchObject({ roleKey: 'owner', status: 'active' })
    await teams.approveMember(id, 'bob')
    await teams.removeMember(id, 'ann')
    expect((await teams.listMembers(id)).map(({ userId }) => userId)).toEqual(['bob'])
  })

  it('stay as they are with a store of your own that can not let anybody in, and the error says so', async () => {
    const { activateMember: _, ...own } = createMemoryTenancyStore()
    const teams = createTenancy({ store: own, roles: {} })
    const { id } = await teams.createTenant({ slug: 'acme', name: 'Acme', ownerId: 'ann' })
    await teams.addMember({ tenantId: id, userId: 'bob', roleKey: 'viewer', status: 'pending_approval' })
    for (const letIn of [teams.approveMember, teams.unfreezeMember]) await expect(letIn(id, 'bob')).rejects.toThrow('your TenancyStore has no activateMember')
    expect(await own.getMembership(id, 'bob')).toMatchObject({ status: 'pending_approval' })
  })
})

describe('createTenancy', () => {
  it('wires scopeQuerier through the injected isolation adapter', () => {
    const isolation = stubIsolation()
    const tenancy = createTenancy({
      store: createMemoryTenancyStore(),
      isolation,
      roles: stubRbac(),
    })
    const fakeQ = {} as never
    tenancy.scopeQuerier!(fakeQ, 'tenant-a')
    expect(isolation.calls).toEqual([{ tenantId: 'tenant-a' }])
  })

  it('round-trips tenant and membership CRUD', async () => {
    const tenancy = createTenancy({
      store: createMemoryTenancyStore(),
      isolation: stubIsolation(),
      roles: stubRbac(),
    })
    const tenant = await tenancy.createTenant({
      slug: 'acme',
      name: 'Acme',
      ownerId: 'owner-1',
    })
    await tenancy.addMember({
      tenantId: tenant.id,
      userId: 'user-1',
      roleKey: 'MEMBER',
      status: 'active',
    })
    const roleOf = async (userId: string) => (await tenancy.listMembers(tenant.id)).find((member) => member.userId === userId)?.roleKey
    expect(await roleOf('user-1')).toBe('MEMBER')
    await tenancy.setMemberRole(tenant.id, 'user-1', 'ADMIN')
    expect(await roleOf('user-1')).toBe('ADMIN')
    await tenancy.removeMember(tenant.id, 'user-1')
    expect(await roleOf('user-1')).toBeUndefined()
  })
})
